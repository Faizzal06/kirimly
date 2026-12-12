/**
 * KirimlyRTC — raw WebRTC interop with the native mobile app.
 * The mobile app streams files over a plain RTCPeerConnection using
 * signaling messages (`webrtc-signal`) relayed by the server, with chunk
 * envelopes `{kind:'chunk'|'complete'}` on a 'kirimly-files' data channel.
 * This module answers incoming offers from mobile peers, assembles the
 * chunk stream, and hands completed blobs to the UI.
 */
export class KirimlyRTC {
  constructor({ myPeerId, sendSignal, getIceServers, onSeed, onProgress, onComplete, onError, onText }) {
    this.myPeerId = myPeerId;
    this.sendSignal = sendSignal;
    this.onSeed = onSeed || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onComplete = onComplete || (() => {});
    this.onError = onError || (() => {});
    this.onText = onText || (() => {});

    this.iceServers = [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    this.pcs = new Map();          // peerId -> RTCPeerConnection
    this.channels = new Map();     // peerId -> Map<label, RTCDataChannel>
    this.pendingCandidates = new Map(); // peerId -> [candidate]
    this.receivers = new Map();    // transferId -> { meta, chunks, received, startTime }

    if (typeof getIceServers === 'function') {
      getIceServers().then((servers) => {
        if (Array.isArray(servers) && servers.length) this.iceServers = servers;
      }).catch(() => {});
    }
  }

  seedIncoming(files, batchId, peerId) {
    for (const f of files) {
      this.receivers.set(f.transferId, {
        meta: {
          transferId: f.transferId,
          fileName: f.fileName,
          fileSize: f.fileSize || 0,
          fileType: f.fileType || 'application/octet-stream',
        },
        chunks: [],
        received: 0,
        startTime: Date.now(),
      });
    }
    if (files.length) this.onSeed(files, batchId, peerId);
  }

  handleSignal(fromPeerId, data) {
    if (!data) return;
    if (data.candidate) {
      const pc = this.pcs.get(fromPeerId);
      if (pc && pc.remoteDescription) {
        pc.addIceCandidate(data.candidate).catch(() => {});
      } else {
        const queue = this.pendingCandidates.get(fromPeerId) || [];
        queue.push(data.candidate);
        this.pendingCandidates.set(fromPeerId, queue);
      }
      return;
    }
    if (data.sdp) {
      const sdpType = data.type || (
        data.sdp.includes('a=type:answer') ? 'answer' :
        data.sdp.includes('a=type:offer') ? 'offer' : null
      );
      if (sdpType === 'answer') {
        const pc = this.pcs.get(fromPeerId);
        if (pc) pc.setRemoteDescription({ type: 'answer', sdp: data.sdp }).catch(() => {});
      } else if (sdpType === 'offer') {
        this._answerOffer(fromPeerId, data.sdp);
      }
    }
  }

  async _answerOffer(fromPeerId, sdp) {
    let pc = this.pcs.get(fromPeerId);
    if (!pc) {
      pc = this._createPeer(fromPeerId);
    }
    await pc.setRemoteDescription({ type: 'offer', sdp });
    this._flushCandidates(fromPeerId, pc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this._emit({
      type: 'webrtc-signal',
      fromPeerId: this.myPeerId(),
      targetPeerId: fromPeerId,
      data: { type: 'answer', sdp: answer.sdp },
    });
  }

  _createPeer(fromPeerId) {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pcs.set(fromPeerId, pc);

    pc.addEventListener('icecandidate', (e) => {
      if (!e.candidate) return;
      this._emit({
        type: 'webrtc-signal',
        fromPeerId: this.myPeerId(),
        targetPeerId: fromPeerId,
        data: { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate },
      });
    });
    pc.addEventListener('datachannel', (e) => {
      this._wireChannel(fromPeerId, e.channel, e.channel.label);
    });
    pc.addEventListener('connectionstatechange', () => {
      if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) {
        this.pcs.delete(fromPeerId);
        this.channels.delete(fromPeerId);
        this.pendingCandidates.delete(fromPeerId);
      }
    });
    return pc;
  }

  _wireChannel(fromPeerId, channel, label) {
    if (!this.channels.has(fromPeerId)) this.channels.set(fromPeerId, new Map());
    this.channels.get(fromPeerId).set(label, channel);
    channel.addEventListener('open', () => this._flushCandidates(fromPeerId, this.pcs.get(fromPeerId)));
    channel.addEventListener('close', () => this.channels.get(fromPeerId)?.delete(label));
    channel.addEventListener('message', (e) => {
      this._handleMessage(fromPeerId, label, e.data);
    });
  }

  async waitForChannel(peerId, label = 'kirimly-files', timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const channel = this.channels.get(peerId)?.get(label);
      if (channel?.readyState === 'open') return channel;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`WebRTC ${label} channel timeout`);
  }

  async sendEnvelope(peerId, envelope, label = 'kirimly-files') {
    const channel = await this.waitForChannel(peerId, label);
    channel.send(typeof envelope === 'string' ? envelope : JSON.stringify(envelope));
  }

  async sendFile(peerId, file, transferId, onProgress = () => {}) {
    const chunkSize = 64 * 1024;
    const totalChunks = Math.ceil(file.size / chunkSize);
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const bytes = new Uint8Array(await file.slice(chunkIndex * chunkSize, Math.min((chunkIndex + 1) * chunkSize, file.size)).arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      await this.sendEnvelope(peerId, {
        kind: 'chunk', transferId, chunkIndex, totalChunks,
        payloadB64: btoa(binary),
      });
      onProgress(file.size ? Math.min(100, ((chunkIndex + 1) * chunkSize / file.size) * 100) : 100);
    }
    await this.sendEnvelope(peerId, { kind: 'complete', transferId });
  }

  _flushCandidates(fromPeerId, pc) {
    const queue = this.pendingCandidates.get(fromPeerId) || [];
    if (!queue.length || !pc?.remoteDescription) return;
    this.pendingCandidates.delete(fromPeerId);
    for (const c of queue) pc.addIceCandidate(c).catch(() => {});
  }

  _handleMessage(fromPeerId, label, raw) {
    if (typeof raw !== 'string') return;
    let env;
    try { env = JSON.parse(raw); } catch { return; }

    if (label === 'kirimly-text' && env.kind === 'text') {
      this.onText(fromPeerId, env.text);
      return;
    }
    if (label !== 'kirimly-files') return;

    if (env.kind === 'chunk') {
      this._onChunk(env);
    } else if (env.kind === 'complete') {
      this._onComplete(env);
    }
  }

  _onChunk(env) {
    const r = this.receivers.get(env.transferId);
    if (!r) return;
    const bytes = this._b64ToBytes(env.payloadB64);
    r.chunks[env.chunkIndex] = bytes;
    r.received += bytes.byteLength;

    const progress = r.meta.fileSize > 0
      ? Math.min(100, (r.received / r.meta.fileSize) * 100)
      : 100;
    const elapsed = (Date.now() - r.startTime) / 1000;
    this.onProgress(env.transferId, progress, elapsed > 0 ? r.received / elapsed : 0);
  }

  _onComplete(env) {
    const r = this.receivers.get(env.transferId);
    if (!r) return;
    this.receivers.delete(env.transferId);
    try {
      const blob = new Blob(r.chunks, { type: r.meta.fileType });
      this.onComplete(env.transferId, blob, r.meta);
    } catch (err) {
      this.onError(env.transferId, err);
    }
  }

  _b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  _emit(msg) {
    this.sendSignal(msg);
  }

  close(peerId) {
    const pc = this.pcs.get(peerId);
    if (pc) { try { pc.close(); } catch {} this.pcs.delete(peerId); }
    this.channels.delete(peerId);
  }
}
