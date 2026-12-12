/**
 * File-transfer — chunked P2P send/receive with batching, per-peer queue, ACK.
 *
 * Hardened against silent stalls:
 * - sender progress is derived from locally sent bytes (not only receiver ACKs)
 * - a watchdog fails transfers when the receiver stops acknowledging
 * - a failed attempt is retried once with a fresh data channel
 * - send buffer backpressure prevents unbounded growth
 * - receiver validates chunk completeness before delivering a file
 */
import { CHUNK_SIZE } from './formatters.js';

const ACK_INTERVAL = 2;
const SEND_YIELD_INTERVAL = 32;
const MAX_BUFFERED_AMOUNT = 4 * 1024 * 1024;
const BUFFER_WAIT_TIMEOUT = 30000;
const ACK_TIMEOUT = 30000;
const MAX_SEND_ATTEMPTS = 2;
const RETRY_DELAY = 400;

function createTransferId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeError(error) {
  return error?.message || 'Transfer gagal';
}

export class FileTransfer {
  constructor(connectToPeer, sendToPeer, {
    onTransfersChanged,
    onToast,
    getBufferedAmount,
    resetConnection,
  } = {}) {
    this.connectToPeer = connectToPeer;
    this.sendToPeer = sendToPeer;
    this.onTransfersChanged = onTransfersChanged || (() => {});
    this.onToast = onToast || (() => {});
    this.getBufferedAmount = getBufferedAmount || (() => 0);
    this.resetConnection = resetConnection || (() => {});

    this.transfers = [];
    this.receivingBuffers = new Map();
    this.pendingFiles = new Map();
    this.peerQueues = new Map();
    this.activeTransfers = new Map();
    this.completionWaiters = new Map();
    this.watchdogs = new Map();
    this._lastProgressRender = new Map();
  }

  // ── transfer record helpers ──────────────────────────────
  _upsert(next) {
    const idx = this.transfers.findIndex((t) => t.id === next.id);
    if (idx === -1) this.transfers = [...this.transfers, next];
    else {
      const updated = [...this.transfers];
      updated[idx] = { ...updated[idx], ...next };
      this.transfers = updated;
    }
    this.onTransfersChanged(this.transfers);
  }

  _mark(transferId, updates) {
    this.transfers = this.transfers.map((t) =>
      t.id === transferId ? { ...t, ...updates } : t
    );
    this.onTransfersChanged(this.transfers);
  }

  _progressOf(transferId) {
    return this.transfers.find((t) => t.id === transferId)?.progress || 0;
  }

  /** Throttled progress update — the list re-renders its whole DOM on _mark. */
  _markProgress(transferId, patch) {
    const now = Date.now();
    const last = this._lastProgressRender.get(transferId) || 0;
    if (now - last < 120) return;
    this._lastProgressRender.set(transferId, now);
    this._mark(transferId, patch);
  }

  _resolveCompletion(id) {
    const waiter = this.completionWaiters.get(id);
    if (waiter) {
      this.completionWaiters.delete(id);
      waiter.resolve();
    }
  }

  _rejectCompletion(id, error) {
    const waiter = this.completionWaiters.get(id);
    if (waiter) {
      this.completionWaiters.delete(id);
      waiter.reject(error instanceof Error ? error : new Error(error || 'Transfer failed'));
    }
  }

  _waitForCompletion(id) {
    return new Promise((resolve, reject) => {
      this.completionWaiters.set(id, { resolve, reject });
    });
  }

  // ── stall watchdog ───────────────────────────────────────
  _startWatchdog(transferId) {
    const state = { lastAckAt: Date.now(), timer: null };
    state.timer = setInterval(() => {
      if (Date.now() - state.lastAckAt <= ACK_TIMEOUT) return;
      this._stopWatchdog(transferId);
      this._rejectCompletion(
        transferId,
        new Error('Penerima tidak merespons — koneksi data tersendat')
      );
    }, 2000);
    this.watchdogs.set(transferId, state);
    return state;
  }

  _touchWatchdog(transferId) {
    const state = this.watchdogs.get(transferId);
    if (state) state.lastAckAt = Date.now();
  }

  _stopWatchdog(transferId) {
    const state = this.watchdogs.get(transferId);
    if (state?.timer) clearInterval(state.timer);
    this.watchdogs.delete(transferId);
  }

  // ── batching ─────────────────────────────────────────────
  requestSendBatch(remotePeerId, files) {
    const batchId = createTransferId();
    const createdAt = Date.now();
    const normalizedFiles = [];
    const nextTransfers = [];

    for (const file of files) {
      const transferId = createTransferId();
      this.pendingFiles.set(transferId, { batchId, remotePeerId, file });

      nextTransfers.push({
        id: transferId,
        batchId,
        peerId: remotePeerId,
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type,
        direction: 'send',
        progress: 0,
        speed: 0,
        status: 'waiting',
        createdAt,
        startTime: createdAt,
      });

      normalizedFiles.push({
        transferId,
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type,
        lastModified: file.lastModified || null,
      });
    }

    this.transfers = [...this.transfers, ...nextTransfers];
    this.onTransfersChanged(this.transfers);

    return {
      batchId,
      files: normalizedFiles,
      totalFiles: normalizedFiles.length,
      totalBytes: normalizedFiles.reduce((s, f) => s + f.fileSize, 0),
    };
  }

  async _waitForWritable(peerId, transferId) {
    const deadline = Date.now() + BUFFER_WAIT_TIMEOUT;
    while (this.getBufferedAmount(peerId) > MAX_BUFFERED_AMOUNT) {
      if (!this.pendingFiles.has(transferId)) throw new Error('Transfer dibatalkan');
      if (Date.now() > deadline) throw new Error('Jalur data tersendat (buffer penuh)');
      await delay(25);
    }
  }

  async _sendChunks(peerId, transferId, batchId, file) {
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    if (!this.sendToPeer(peerId, {
      type: 'file-start',
      batchId,
      transferId,
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type,
      totalChunks,
      chunkSize: CHUNK_SIZE,
    })) {
      throw new Error('Koneksi data belum siap');
    }

    const startedAt = Date.now();
    for (let index = 0; index < totalChunks; index++) {
      if (!this.pendingFiles.has(transferId)) throw new Error('Transfer dibatalkan');
      await this._waitForWritable(peerId, transferId);

      const start = index * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunk = await file.slice(start, end).arrayBuffer();

      if (!this.sendToPeer(peerId, {
        type: 'file-chunk',
        batchId,
        transferId,
        index,
        data: chunk,
      })) {
        throw new Error('Koneksi data terputus saat mengirim');
      }

      const elapsed = (Date.now() - startedAt) / 1000;
      const sentProgress = file.size > 0
        ? Math.min(99, (end / file.size) * 100)
        : 99;
      this._markProgress(transferId, {
        progress: Math.max(this._progressOf(transferId), sentProgress),
        speed: elapsed > 0 ? end / elapsed : 0,
      });

      if ((index + 1) % SEND_YIELD_INTERVAL === 0) await delay(0);
    }

    if (!this.sendToPeer(peerId, {
      type: 'file-complete',
      batchId,
      transferId,
    })) {
      throw new Error('Koneksi data terputus saat menyelesaikan transfer');
    }
  }

  async _runTransfer(peerId, transferId) {
    let lastError = null;

    for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt++) {
      if (!this.pendingFiles.has(transferId)) throw new Error('Transfer dibatalkan');

      try {
        if (attempt > 1) {
          console.warn(`[Transfer] Retry ${attempt}/${MAX_SEND_ATTEMPTS} untuk ${transferId}`);
          this.resetConnection(peerId);
          await delay(RETRY_DELAY);
        }

        await this.connectToPeer(peerId);
        const pending = this.pendingFiles.get(transferId);
        if (!pending) throw new Error('Transfer dibatalkan');

        this._mark(transferId, {
          status: 'transferring',
          error: null,
          startTime: Date.now(),
        });

        const completion = this._waitForCompletion(transferId);
        // Prevent an unhandled rejection when sending fails before we await it.
        completion.catch(() => {});
        this._startWatchdog(transferId);
        try {
          await this._sendChunks(peerId, transferId, pending.batchId, pending.file);
          await completion;
        } finally {
          this._stopWatchdog(transferId);
        }
        return;
      } catch (error) {
        lastError = error;
        this._rejectCompletion(transferId, error);
        console.warn(`[Transfer] Percobaan ${attempt} gagal untuk ${transferId}:`, describeError(error));
      }
    }

    throw lastError || new Error('Transfer gagal');
  }

  _processPeerQueue(remotePeerId) {
    if (this.activeTransfers.has(remotePeerId)) return;

    const queue = this.peerQueues.get(remotePeerId) || [];
    if (queue.length === 0) return;

    const nextTransferId = queue.shift();
    this.peerQueues.set(remotePeerId, queue);

    const pending = this.pendingFiles.get(nextTransferId);
    if (!pending) {
      this._processPeerQueue(remotePeerId);
      return;
    }

    this.activeTransfers.set(remotePeerId, nextTransferId);
    this._mark(nextTransferId, {
      status: 'connecting',
      error: null,
      progress: 0,
      speed: 0,
      startTime: Date.now(),
    });

    const fileName = pending.file.name;

    this._runTransfer(remotePeerId, nextTransferId)
      .catch((err) => {
        const message = describeError(err);
        if (message === 'Transfer dibatalkan') return;
        console.error('[Transfer] Send error:', err);
        this._mark(nextTransferId, {
          status: 'error',
          error: message,
          speed: 0,
        });
        this.onToast(`${fileName}: ${message}`, 'error');
      })
      .finally(() => {
        this._stopWatchdog(nextTransferId);
        this._lastProgressRender.delete(nextTransferId);
        this.pendingFiles.delete(nextTransferId);
        if (this.activeTransfers.get(remotePeerId) === nextTransferId) {
          this.activeTransfers.delete(remotePeerId);
        }
        this._processPeerQueue(remotePeerId);
      });
  }

  getPendingFile(transferId) {
    return this.pendingFiles.get(transferId)?.file || null;
  }

  markTransferCompleted(transferId) {
    const pending = this.pendingFiles.get(transferId);
    if (!pending) return;
    this.pendingFiles.delete(transferId);
    this._resolveCompletion(transferId);
    this._mark(transferId, { progress: 100, speed: 0, status: 'completed' });
  }

  enqueueAcceptedTransfers(remotePeerId, transferIds) {
    if (!transferIds?.length) return;
    const queue = this.peerQueues.get(remotePeerId) || [];

    for (const id of transferIds) {
      const known = this.pendingFiles.has(id);
      const queued = queue.includes(id);
      const active = this.activeTransfers.get(remotePeerId) === id;
      if (!known || queued || active) continue;
      queue.push(id);
      this._mark(id, { status: 'queued', error: null });
    }

    this.peerQueues.set(remotePeerId, queue);
    this._processPeerQueue(remotePeerId);
  }

  rejectTransfers(transferIds, errorMessage = 'Transfer declined by receiver') {
    for (const id of transferIds) {
      const pending = this.pendingFiles.get(id);
      this.pendingFiles.delete(id);
      this._rejectCompletion(id, errorMessage);

      if (pending) {
        const queue = this.peerQueues.get(pending.remotePeerId) || [];
        this.peerQueues.set(pending.remotePeerId, queue.filter((q) => q !== id));
      }
      this._mark(id, { status: 'error', error: errorMessage, speed: 0 });
    }
  }

  /** Fail the active transfer for a peer whose channel died, so retry can kick in. */
  handlePeerDisconnected(remotePeerId) {
    const activeId = this.activeTransfers.get(remotePeerId);
    if (!activeId) return;
    this._rejectCompletion(activeId, new Error('Koneksi perangkat terputus'));
  }

  _normalizeIncoming(data) {
    if (Array.isArray(data.files) && data.files.length > 0) return data.files;
    if (data.transferId && data.fileName) {
      return [{ transferId: data.transferId, fileName: data.fileName, fileSize: data.fileSize, fileType: data.fileType }];
    }
    return [];
  }

  handleIncomingSignal(data) {
    switch (data.type) {
      case 'file-request': {
        const files = this._normalizeIncoming(data);
        const totalBytes = data.totalBytes ?? files.reduce((s, f) => s + (f.fileSize || 0), 0);
        return {
          ...data,
          batchId: data.batchId || `legacy-${Date.now()}`,
          files,
          totalFiles: data.totalFiles || files.length,
          totalBytes,
        };
      }
      case 'file-response': {
        const acceptedIds = data.acceptedTransferIds || (data.accepted ? (data.transferIds || []) : []);
        const rejectedIds = data.rejectedTransferIds || (!data.accepted ? (data.transferIds || []) : []);
        return { acceptedIds, rejectedIds, batchId: data.batchId, fromPeerId: data.fromPeerId };
      }
      default:
        return null;
    }
  }

  _handleChunkBuffer(data, fromPeerId, buffer, bytes) {
    if (!buffer || !bytes) return;
    if (buffer.chunks[data.index]) return; // duplicate chunk, already counted
    buffer.chunks[data.index] = bytes;
    buffer.receivedCount++;
    buffer.receivedBytes += bytes.byteLength || 0;

    const progress = buffer.info.fileSize > 0
      ? Math.min(100, (buffer.receivedBytes / buffer.info.fileSize) * 100)
      : 100;
    const elapsed = (Date.now() - buffer.startTime) / 1000;
    const speed = elapsed > 0 ? buffer.receivedBytes / elapsed : 0;

    this._markProgress(data.transferId, { progress, speed, status: 'transferring' });

    if (buffer.receivedCount % ACK_INTERVAL === 0) {
      this.sendToPeer(fromPeerId, {
        type: 'progress-ack',
        batchId: buffer.info.batchId,
        transferId: data.transferId,
        progress,
        speed,
      });
    }
  }

  handleIncomingData(fromPeerId, data) {
    if (!data?.type) return;

    switch (data.type) {
      case 'file-start': {
        this.receivingBuffers.set(data.transferId, {
          info: data,
          chunks: new Array(data.totalChunks),
          receivedCount: 0,
          receivedBytes: 0,
          startTime: Date.now(),
        });
        this._upsert({
          id: data.transferId,
          batchId: data.batchId || data.transferId,
          peerId: fromPeerId,
          fileName: data.fileName,
          fileSize: data.fileSize,
          fileType: data.fileType,
          direction: 'receive',
          progress: 0,
          speed: 0,
          status: 'transferring',
          createdAt: Date.now(),
          startTime: Date.now(),
        });
        break;
      }
      case 'file-chunk': {
        const buffer = this.receivingBuffers.get(data.transferId);
        if (!buffer) return;

        const payload = data.data;
        if (payload instanceof ArrayBuffer) {
          this._handleChunkBuffer(data, fromPeerId, buffer, payload);
        } else if (ArrayBuffer.isView(payload)) {
          this._handleChunkBuffer(
            data,
            fromPeerId,
            buffer,
            payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
          );
        } else if (typeof Blob !== 'undefined' && payload instanceof Blob) {
          payload.arrayBuffer().then((raw) => {
            this._handleChunkBuffer(data, fromPeerId, buffer, raw);
          }).catch(() => {
            console.error('[Transfer] Unable to decode chunk', data.transferId, data.index);
          });
        } else {
          console.error('[Transfer] Unexpected chunk payload type:', typeof payload);
        }
        break;
      }
      case 'file-complete': {
        const buffer = this.receivingBuffers.get(data.transferId);
        if (!buffer) {
          this.sendToPeer(fromPeerId, {
            type: 'progress-ack',
            transferId: data.transferId,
            error: 'Data file tidak lengkap',
          });
          return;
        }

        this.receivingBuffers.delete(data.transferId);

        const missing = buffer.receivedCount !== buffer.info.totalChunks;
        if (missing) {
          this._mark(data.transferId, {
            status: 'error',
            error: 'Data file tidak lengkap',
            speed: 0,
          });
          this.sendToPeer(fromPeerId, {
            type: 'progress-ack',
            batchId: buffer.info.batchId,
            transferId: data.transferId,
            error: 'Data file tidak lengkap',
          });
          return;
        }

        try {
          const blob = new Blob(buffer.chunks, { type: buffer.info.fileType });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = buffer.info.fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (err) {
          console.error('[Transfer] Unable to assemble received file:', err);
          this._mark(data.transferId, {
            status: 'error',
            error: 'Gagal menyusun file',
            speed: 0,
          });
          return;
        }

        this._mark(data.transferId, { progress: 100, speed: 0, status: 'completed' });
        this.sendToPeer(fromPeerId, {
          type: 'progress-ack',
          batchId: buffer.info.batchId,
          transferId: data.transferId,
          progress: 100,
          speed: 0,
          completed: true,
        });
        break;
      }
      case 'progress-ack': {
        this._touchWatchdog(data.transferId);

        if (data.error) {
          this._rejectCompletion(data.transferId, new Error(data.error));
          this._mark(data.transferId, { status: 'error', error: data.error, speed: 0 });
          break;
        }

        const progress = data.completed
          ? 100
          : Math.max(this._progressOf(data.transferId), Number(data.progress) || 0);
        if (data.completed) {
          this._mark(data.transferId, { progress: 100, speed: 0, status: 'completed' });
          this._resolveCompletion(data.transferId);
        } else {
          this._markProgress(data.transferId, {
            progress,
            speed: data.speed || 0,
            status: 'transferring',
          });
        }
        break;
      }
      default:
        break;
    }
  }

  // ── incoming (native protocol) records ────────────────────
  addIncomingTransfers(files, batchId, peerId) {
    const now = Date.now();
    for (const f of files) {
      this._upsert({
        id: f.transferId,
        batchId,
        peerId,
        fileName: f.fileName,
        fileSize: f.fileSize || 0,
        fileType: f.fileType || '',
        direction: 'receive',
        progress: 0,
        speed: 0,
        status: 'transferring',
        createdAt: now,
        startTime: now,
      });
    }
  }

  updateIncomingTransfer(transferId, patch) {
    this._mark(transferId, patch);
  }

  acceptAll(batch) {
    if (!batch) return;
    const ids = batch.files.map((f) => f.transferId);
    this.enqueueAcceptedTransfers(batch.fromPeerId, ids);
    return ids;
  }

  removeTransfer(transferId) {
    const pending = this.pendingFiles.get(transferId);
    if (pending) {
      this.pendingFiles.delete(transferId);
      const queue = this.peerQueues.get(pending.remotePeerId) || [];
      this.peerQueues.set(pending.remotePeerId, queue.filter((q) => q !== transferId));
      this._rejectCompletion(transferId, new Error('Transfer dibatalkan'));
    }
    this._stopWatchdog(transferId);
    this._lastProgressRender.delete(transferId);
    this.transfers = this.transfers.filter((t) => t.id !== transferId);
    this.onTransfersChanged(this.transfers);
  }

  clearCompleted() {
    this.transfers = this.transfers.filter(
      (t) => t.status !== 'completed' && t.status !== 'error'
    );
    this.onTransfersChanged(this.transfers);
  }
}
