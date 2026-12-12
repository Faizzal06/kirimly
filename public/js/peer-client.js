/**
 * Peer-client — thin wrapper around PeerJS (loaded from esm.sh CDN).
 * Manages the Peer instance, data connections, and incoming data events.
 *
 * Adds explicit connection-state notifications, buffered-amount introspection
 * (for backpressure) and forced reconnects, so the transfer layer can fail
 * loudly instead of hanging on a zombie data channel.
 */
import Peer from 'https://esm.sh/peerjs@1.5.5';

const CONNECT_TIMEOUT = 20000;

function debugEnabled() {
  try {
    const value = new URLSearchParams(window.location.search).get('debug');
    if (value === '1') return true;
    if (value === '0') return false;
    return window.localStorage.getItem('kirimly_debug') === '1';
  } catch {
    return false;
  }
}

export class PeerClient {
  constructor() {
    this.peer = null;
    this.peerId = null;
    this.status = 'connecting';
    this.connections = new Map();
    this.debug = debugEnabled();
    this._dataHandler = null;
    this._statusHandlers = new Set();
    this._connectionStateHandlers = new Set();
    this._wiredConnections = new WeakSet();
  }

  onStatus(handler) {
    this._statusHandlers.add(handler);
    return () => this._statusHandlers.delete(handler);
  }

  onData(handler) {
    this._dataHandler = handler;
  }

  /** Called with (peerId, state) where state is 'closed' | 'failed' | 'disconnected'. */
  onConnectionState(handler) {
    this._connectionStateHandlers.add(handler);
    return () => this._connectionStateHandlers.delete(handler);
  }

  _emitStatus() {
    for (const h of this._statusHandlers) h(this.status);
  }

  _emitConnectionState(peerId, state) {
    for (const h of this._connectionStateHandlers) h(peerId, state);
  }

  async init() {
    let iceServers = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];

    try {
      const res = await fetch('/api/ice-servers');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.iceServers) && data.iceServers.length) {
          iceServers = data.iceServers;
        }
      }
    } catch (err) {
      console.warn('[Peer] Failed to fetch ICE servers, using defaults:', err);
    }

    console.log('[Peer] Using ICE servers:', iceServers.map((s) => s.urls));

    this.peer = new Peer({
      host: window.location.hostname,
      port: window.location.port || (window.location.protocol === 'https:' ? 443 : 80),
      path: '/peerjs',
      secure: window.location.protocol === 'https:',
      config: { iceServers },
      // debug: 1 keeps PeerJS internal errors visible (debug: 0 hides the
      // "Error when sending" logs that used to make stalls silent).
      debug: this.debug ? 3 : 1,
    });

    this.peer.on('open', (id) => {
      this.peerId = id;
      this.status = 'connected';
      this._emitStatus();
      console.log('[Peer] Connected with ID:', id);
    });

    this.peer.on('connection', (conn) => {
      this._setupConnection(conn);
    });

    this.peer.on('error', (err) => {
      console.error('[Peer] Error:', err);
      if (err.type === 'unavailable-id' || err.type === 'server-error') {
        this.status = 'error';
        this._emitStatus();
      }
    });

    this.peer.on('disconnected', () => {
      console.log('[Peer] Disconnected, reconnecting...');
      this.status = 'connecting';
      this._emitStatus();
      this.peer.reconnect();
    });
  }

  _setupConnection(conn) {
    if (this._wiredConnections.has(conn)) return;
    this._wiredConnections.add(conn);

    const peerId = conn.peer;
    const trackOpen = () => {
      this.connections.set(peerId, conn);
      console.log('[Peer] Data channel open with:', peerId);
    };

    // PeerJS emits 'connection' on offer receipt, but the channel can already
    // be open when the handler is attached — check the current state too.
    if (conn.open) trackOpen();
    conn.on('open', trackOpen);

    conn.on('data', (data) => {
      if (this._dataHandler) this._dataHandler(peerId, data);
    });

    conn.on('close', () => {
      if (this.connections.get(peerId) === conn) this.connections.delete(peerId);
      console.log('[Peer] Connection closed with:', peerId);
      this._emitConnectionState(peerId, 'closed');
    });

    conn.on('error', (err) => {
      console.error('[Peer] Connection error with', peerId, ':', err);
      this._emitConnectionState(peerId, 'error');
    });

    conn.on('iceStateChanged', (state) => {
      if (this.debug) console.log('[Peer] ICE state with', peerId, ':', state);
      if (state === 'failed' || state === 'disconnected') {
        this._emitConnectionState(peerId, state);
      }
    });
  }

  connectToPeer(remotePeerId) {
    return new Promise((resolve, reject) => {
      const peer = this.peer;
      if (!peer) return reject(new Error('Peer not initialized'));

      const existing = this.connections.get(remotePeerId);
      if (existing?.open) return resolve(existing);
      if (existing) this.closeConnection(remotePeerId);

      const conn = peer.connect(remotePeerId, {
        serialization: 'binary',
        reliable: true,
      });
      this._setupConnection(conn);

      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => {
        finish(() => {
          try { conn.close(); } catch { /* ignore */ }
          reject(new Error('Koneksi ke perangkat timeout'));
        });
      }, CONNECT_TIMEOUT);

      conn.on('open', () => {
        finish(() => {
          this.connections.set(remotePeerId, conn);
          resolve(conn);
        });
      });

      conn.on('close', () => {
        finish(() => reject(new Error('Koneksi ditutup sebelum terbuka')));
      });

      conn.on('error', (err) => {
        finish(() => reject(err instanceof Error ? err : new Error('Koneksi gagal')));
      });
    });
  }

  sendToPeer(remotePeerId, data) {
    const conn = this.connections.get(remotePeerId);
    if (!conn?.open) return false;
    try {
      conn.send(data);
      return true;
    } catch (err) {
      console.error('[Peer] Send failed:', err);
      return false;
    }
  }

  /** Bytes queued in the underlying SCTP channel (0 when unknown). */
  getBufferedAmount(remotePeerId) {
    const conn = this.connections.get(remotePeerId);
    return conn?.dataChannel?.bufferedAmount || 0;
  }

  /** Force-close a possibly zombie connection so the next attempt renegotiates. */
  closeConnection(remotePeerId) {
    const conn = this.connections.get(remotePeerId);
    if (!conn) return;
    this.connections.delete(remotePeerId);
    try { conn.close(); } catch { /* ignore */ }
    this._emitConnectionState(remotePeerId, 'closed');
  }
}
