/**
 * Peer-client — thin wrapper around PeerJS (loaded from esm.sh CDN).
 * Manages the Peer instance, data connections, and incoming data events.
 */
import Peer from 'https://esm.sh/peerjs@1.5.5';

export class PeerClient {
  constructor() {
    this.peer = null;
    this.peerId = null;
    this.status = 'connecting';
    this.connections = new Map();
    this._dataHandler = null;
    this._statusHandlers = new Set();
  }

  onStatus(handler) {
    this._statusHandlers.add(handler);
    return () => this._statusHandlers.delete(handler);
  }

  onData(handler) {
    this._dataHandler = handler;
  }

  _emitStatus() {
    for (const h of this._statusHandlers) h(this.status);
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
    conn.on('open', () => {
      this.connections.set(conn.peer, conn);
      console.log('[Peer] Data channel open with:', conn.peer);
    });
    conn.on('data', (data) => {
      if (this._dataHandler) this._dataHandler(conn.peer, data);
    });
    conn.on('close', () => {
      this.connections.delete(conn.peer);
      console.log('[Peer] Connection closed with:', conn.peer);
    });
    conn.on('error', (err) => {
      console.error('[Peer] Connection error with', conn.peer, ':', err);
    });
  }

  connectToPeer(remotePeerId) {
    return new Promise((resolve, reject) => {
      const peer = this.peer;
      if (!peer) return reject(new Error('Peer not initialized'));

      const existing = this.connections.get(remotePeerId);
      if (existing?.open) return resolve(existing);

      const conn = peer.connect(remotePeerId, {
        serialization: 'binary',
        reliable: true,
      });

      conn.on('open', () => {
        this._setupConnection(conn);
        this.connections.set(remotePeerId, conn);
        resolve(conn);
      });
      conn.on('error', reject);

      setTimeout(() => {
        if (!conn.open) reject(new Error('Connection timeout'));
      }, 30000);
    });
  }

  sendToPeer(remotePeerId, data) {
    const conn = this.connections.get(remotePeerId);
    if (conn?.open) {
      conn.send(data);
      return true;
    }
    return false;
  }
}
