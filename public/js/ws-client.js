/**
 * WS-client — WebSocket signaling for device discovery & relay signals.
 */
import { getDeviceInfo, getDeviceInfoAsync, sanitizeDeviceName, setDeviceName } from './device-info.js';

export class WSClient {
  constructor(peerId) {
    this.peerId = peerId;
    this.ws = null;
    this.connected = false;
    this.selfNetworkId = null;
    this.deviceName = null;
    this._messageHandlers = new Set();
    this._statusHandlers = new Set();
    this._nameHandlers = new Set();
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

  /** Notifies with the name this client is registered under (after enrichment). */
  onDeviceNameChange(handler) {
    this._nameHandlers.add(handler);
    if (this.deviceName) handler(this.deviceName);
    return () => this._nameHandlers.delete(handler);
  }

  _setDeviceName(name) {
    this.deviceName = name;
    for (const h of this._nameHandlers) h(name);
  }

  /** User-initiated rename — persists locally and tells the server. */
  updateDeviceName(name) {
    const clean = sanitizeDeviceName(name);
    if (!clean) return;
    setDeviceName(clean);
    this._setDeviceName(clean);
    if (this.connected) {
      this.sendSignal({ type: 'update-device-name', deviceName: clean });
    }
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

      let info;
      try {
        info = await getDeviceInfoAsync();
      } catch {
        info = getDeviceInfo();
      }
      if (this.ws !== ws) return; // a newer socket replaced this one

      const { deviceName, browser, os, model } = info;
      this._setDeviceName(deviceName);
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
