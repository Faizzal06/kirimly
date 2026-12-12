/**
 * WS-client — WebSocket signaling for device discovery & relay signals.
 */
import { getDeviceInfoAsync } from './device-info.js';

export class WSClient {
  constructor(peerId) {
    this.peerId = peerId;
    this.ws = null;
    this.connected = false;
    this.selfNetworkId = null;
    this._messageHandlers = new Set();
    this._statusHandlers = new Set();
    this._reconnectTimer = null;
  }

  onMessage(handler) {
    this._messageHandlers.add(handler);
    return () => this._messageHandlers.delete(handler);
  }

  onConnectionChange(handler) {
    this._statusHandlers.add(handler);
    handler(this.connected);
    return () => this._statusHandlers.delete(handler);
  }

  _emitStatus() {
    for (const h of this._statusHandlers) h(this.connected);
  }

  connect() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.onopen = async () => {
      this.connected = true;
      this._emitStatus();
      const { deviceName, browser, os, model } = await getDeviceInfoAsync();
      this.deviceName = deviceName;
      ws.send(JSON.stringify({
        type: 'register',
        peerId: this.peerId,
        deviceName,
        browser,
        os,
        model,
        clientType: 'web',
      }));
      console.log('[WS] Connected and registered as', this.peerId, '| device:', deviceName);
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'self-network') {
          this.selfNetworkId = data.networkId;
        }
        for (const h of this._messageHandlers) h(data);
      } catch (err) {
        console.error('[WS] Error parsing message:', err);
      }
    };

    ws.onclose = () => {
      this.connected = false;
      this._emitStatus();
      console.log('[WS] Disconnected. Reconnecting in 3s...');
      this._reconnectTimer = setTimeout(() => this.connect(), 3000);
    };

    ws.onerror = (err) => console.error('[WS] Error:', err);
  }

  sendSignal(data) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  destroy() {
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    if (this.ws) this.ws.close();
  }
}
