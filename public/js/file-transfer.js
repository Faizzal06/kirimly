/**
 * File-transfer — chunked P2P send/receive with batching, per-peer queue, ACK.
 * Mirrors the old useFileTransfer hook logic, minus React.
 */
import { CHUNK_SIZE } from './formatters.js';

const ACK_INTERVAL = 8;
const SEND_YIELD_INTERVAL = 64;

function createTransferId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export class FileTransfer {
  constructor(connectToPeer, sendToPeer, { onTransfersChanged, onToast } = {}) {
    this.connectToPeer = connectToPeer;
    this.sendToPeer = sendToPeer;
    this.onTransfersChanged = onTransfersChanged || (() => {});
    this.onToast = onToast || (() => {});

    this.transfers = [];
    this.receivingBuffers = new Map();
    this.pendingFiles = new Map();
    this.peerQueues = new Map();
    this.activeTransfers = new Map();
    this.completionWaiters = new Map();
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

  _processPeerQueue(remotePeerId) {
    if (this.activeTransfers.has(remotePeerId)) return;

    const queue = this.peerQueues.get(remotePeerId) || [];
    if (queue.length === 0) return;

    const nextTransferId = queue.shift();
    this.peerQueues.set(remotePeerId, queue);
    this.activeTransfers.set(remotePeerId, nextTransferId);

    const pending = this.pendingFiles.get(nextTransferId);
    if (!pending) {
      this.activeTransfers.delete(remotePeerId);
      return;
    }

    const { batchId, file } = pending;
    const completionPromise = this._waitForCompletion(nextTransferId);

    this._mark(nextTransferId, { status: 'connecting', error: null, progress: 0, speed: 0, startTime: Date.now() });

    this.connectToPeer(remotePeerId)
      .then(() => {
        this._mark(nextTransferId, { status: 'transferring', startTime: Date.now() });

        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
        if (!this.sendToPeer(remotePeerId, {
          type: 'file-start',
          batchId,
          transferId: nextTransferId,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type,
          totalChunks,
          chunkSize: CHUNK_SIZE,
        })) {
          throw new Error('Unable to send file metadata');
        }

        return (async () => {
          for (let index = 0; index < totalChunks; index++) {
            const start = index * CHUNK_SIZE;
            const end = Math.min(start + CHUNK_SIZE, file.size);
            const chunk = await file.slice(start, end).arrayBuffer();

            if (!this.sendToPeer(remotePeerId, {
              type: 'file-chunk',
              batchId,
              transferId: nextTransferId,
              index,
              data: chunk,
            })) {
              throw new Error('Unable to send file chunk');
            }
            if ((index + 1) % SEND_YIELD_INTERVAL === 0) {
              await new Promise((r) => setTimeout(r, 0));
            }
          }

          if (!this.sendToPeer(remotePeerId, {
            type: 'file-complete',
            batchId,
            transferId: nextTransferId,
          })) {
            throw new Error('Unable to finalize file transfer');
          }
          if (totalChunks === 0) await new Promise((r) => setTimeout(r, 0));
        })();
      })
      .then(() => completionPromise)
      .catch((err) => {
        console.error('[Transfer] Send error:', err);
        this._rejectCompletion(nextTransferId, err);
        this._mark(nextTransferId, { status: 'error', error: err.message || 'Transfer failed', speed: 0 });
      })
      .finally(() => {
        this.pendingFiles.delete(nextTransferId);
        this.activeTransfers.delete(remotePeerId);
        this._processPeerQueue(remotePeerId);
      });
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
        buffer.chunks[data.index] = data.data;
        buffer.receivedCount++;
        buffer.receivedBytes += data.data?.byteLength || 0;

        const progress = buffer.info.fileSize > 0
          ? Math.min(100, (buffer.receivedBytes / buffer.info.fileSize) * 100)
          : 100;
        const elapsed = (Date.now() - buffer.startTime) / 1000;
        const speed = elapsed > 0 ? buffer.receivedBytes / elapsed : 0;

        this._mark(data.transferId, { progress, speed, status: 'transferring' });

        if (buffer.receivedCount % ACK_INTERVAL === 0) {
          this.sendToPeer(fromPeerId, {
            type: 'progress-ack',
            batchId: buffer.info.batchId,
            transferId: data.transferId,
            progress,
            speed,
          });
        }
        break;
      }
      case 'file-complete': {
        const buffer = this.receivingBuffers.get(data.transferId);
        if (!buffer) return;

        const blob = new Blob(buffer.chunks, { type: buffer.info.fileType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = buffer.info.fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        this.receivingBuffers.delete(data.transferId);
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
        this._mark(data.transferId, {
          progress: data.progress,
          speed: data.speed,
          status: data.completed ? 'completed' : 'transferring',
        });
        if (data.completed) this._resolveCompletion(data.transferId);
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
    }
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
