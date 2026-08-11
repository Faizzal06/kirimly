/**
 * main.js — app entry point. Wires the P2P engine to the UI.
 * Runs only on the /app page (body[data-page="app"]).
 */
import { PeerClient } from './peer-client.js';
import { WSClient } from './ws-client.js';
import { FileTransfer } from './file-transfer.js';
import { KirimlyRTC } from './kirimly-rtc.js';
import { getDeviceInfo } from './device-info.js';
import { PeerGrid } from './ui/peer-grid.js';
import { TransferList } from './ui/transfer-list.js';
import { Modals } from './ui/modals.js';
import { DeviceNameEditor } from './ui/device-name.js';
import { DropZone } from './ui/drop-zone.js';
import { ToastManager } from './ui/toast.js';

const toast = new ToastManager(document.getElementById('toast-container'));

function setStatus(connected, peerId) {
  const dot = document.getElementById('status-dot');
  const label = document.querySelector('#network-status [data-field="status-label"]');
  if (dot) dot.classList.toggle('online', !!connected);
  if (label) label.textContent = connected ? 'Terhubung' : 'Menghubungkan...';
}

function boot() {
  if (document.body?.dataset.page !== 'app') return;

  let deviceName = getDeviceInfo().deviceName;

  const peer = new PeerClient();

  const ws = new WSClient(null);
  const transfer = new FileTransfer(
    (remotePeerId) => peer.connectToPeer(remotePeerId),
    (remotePeerId, data) => peer.sendToPeer(remotePeerId, data),
    {
      onTransfersChanged: (transfers) => transferList.render(transfers),
      onToast: (msg, type) => toast.add(msg, type),
    }
  );

  const peerGrid = new PeerGrid({
    onSendFile: (peerId, files) => handleSendFile(peerId, files),
    onSendText: (peerId, name) => modals.showSendText({ peerId, deviceName: name }, { onSend: (text) => sendText(peerId, text) }),
  });

  const transferList = new TransferList();
  transferList.setOnClearCompleted(() => transfer.clearCompleted());
  transferList.onRemove = (id) => transfer.removeTransfer(id);

  const rtc = new KirimlyRTC({
    myPeerId: () => ws.peerId,
    sendSignal: (msg) => ws.sendSignal(msg),
    getIceServers: async () => {
      const res = await fetch('/api/ice-servers');
      const data = await res.json();
      return data.iceServers;
    },
    onSeed: (files, batchId, peerId) => transfer.addIncomingTransfers(files, batchId, peerId),
    onProgress: (transferId, progress, speed) =>
      transfer.updateIncomingTransfer(transferId, { progress, speed, status: 'transferring' }),
    onComplete: (transferId, blob, meta) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = meta.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      transfer.updateIncomingTransfer(transferId, { progress: 100, speed: 0, status: 'completed' });
      toast.add(`${meta.fileName} diterima!`, 'success');
    },
    onError: (transferId, err) =>
      transfer.updateIncomingTransfer(transferId, { status: 'error', error: err?.message || 'Gagal', speed: 0 }),
    onText: (fromPeerId, text) => {
      const peer = peerGrid.peers.find((p) => p.peerId === fromPeerId);
      modals.showIncomingText(
        { fromPeerId, fromDeviceName: peer?.deviceName || 'Perangkat', text },
        { onCopied: () => toast.add('Teks disalin ke clipboard!', 'success') },
      );
    },
  });

  const modals = new Modals({ toast });

  const deviceNameEditor = new DeviceNameEditor({
    onChange: (name) => {
      deviceName = name;
      // Re-register with new name
      ws.sendSignal({
        type: 'register',
        peerId: ws.peerId,
        deviceName: name,
        browser: getDeviceInfo().browser,
        os: getDeviceInfo().os,
        model: '',
      });
      toast.add('Nama perangkat diperbarui', 'success');
    },
  });

  // ── Peer data flow ────────────────────────────────────────
  peer.onData((fromPeerId, data) => {
    transfer.handleIncomingData(fromPeerId, data);
  });

  ws.onMessage((data) => {
    if (data.type === 'peer-list') {
      const activePeers = data.peers.filter((p) => p.peerId !== ws.peerId);
      peerGrid.setPeers(activePeers);
      dropZone.setPeers(activePeers);
    } else if (data.type === 'self-network') {
      peerGrid.setSelfNetworkId(data.networkId);
    } else if (data.type === 'file-request') {
      const request = transfer.handleIncomingSignal(data);
      if (!request || request.files.length === 0) return;
      modals.showIncomingFile(request, {
        onAccept: () => {
          const ids = request.files.map((f) => f.transferId);
          rtc.seedIncoming(request.files, request.batchId, request.fromPeerId);
          ws.sendSignal({
            type: 'file-response',
            batchId: request.batchId,
            targetPeerId: request.fromPeerId,
            accepted: true,
            acceptedTransferIds: ids,
            rejectedTransferIds: [],
          });
          transfer.enqueueAcceptedTransfers(request.fromPeerId, ids);
          toast.add(`${ids.length} transfer file diterima`, 'success');
        },
        onReject: () => {
          const ids = request.files.map((f) => f.transferId);
          ws.sendSignal({
            type: 'file-response',
            batchId: request.batchId,
            targetPeerId: request.fromPeerId,
            accepted: false,
            acceptedTransferIds: [],
            rejectedTransferIds: ids,
          });
          toast.add('Transfer file ditolak', 'info');
        },
      });
      toast.add(`File masuk: ${request.files.length} file`, 'info', 6000);
    } else if (data.type === 'file-response') {
      const { acceptedIds, rejectedIds } = transfer.handleIncomingSignal(data) || {};
      if (acceptedIds?.length) transfer.enqueueAcceptedTransfers(data.fromPeerId, acceptedIds);
      if (rejectedIds?.length) transfer.rejectTransfers(rejectedIds);
      if (acceptedIds?.length) toast.add(`Transfer batch diterima: ${acceptedIds.length} file`, 'success');
      else if (rejectedIds?.length) toast.add('Transfer file ditolak.', 'warning');
    } else if (data.type === 'webrtc-signal') {
      rtc.handleSignal(data.fromPeerId, data.data);
    } else if (data.type === 'text-incoming') {
      modals.showIncomingText(
        { fromPeerId: data.fromPeerId, fromDeviceName: data.fromDeviceName, text: data.text },
        { onCopied: () => toast.add('Teks disalin ke clipboard!', 'success') }
      );
      toast.add(`Teks masuk dari ${data.fromDeviceName || 'Perangkat'}`, 'info', 6000);
    }
  });

  // ── Actions ───────────────────────────────────────────────
  async function handleSendFile(targetPeerId, files) {
    try {
      const batch = transfer.requestSendBatch(targetPeerId, files);
      if (batch.files.length === 0) return;
      ws.sendSignal({
        type: 'file-request',
        batchId: batch.batchId,
        targetPeerId,
        files: batch.files,
        totalFiles: batch.totalFiles,
        totalBytes: batch.totalBytes,
        fromDeviceName: deviceName,
      });
      toast.add(`Menunggu persetujuan untuk ${batch.totalFiles} file...`, 'info');
    } catch (err) {
      toast.add(err.message || 'Gagal menyiapkan transfer file', 'error');
    }
  }

  function sendText(targetPeerId, text) {
    ws.sendSignal({
      type: 'text-send',
      targetPeerId,
      text,
      fromDeviceName: deviceName,
    });
    toast.add('Teks terkirim!', 'success');
  }

  const dropZone = new DropZone({
    onPickPeer: (peerId, files) => handleSendFile(peerId, files),
  });

  // ── Bootstrap ─────────────────────────────────────────────
  ws.onConnectionChange((connected) => setStatus(connected));

  peer.init().then(() => {
    // Poll for PeerJS id, then connect WS signaling with it
    const checkId = setInterval(() => {
      if (peer.peerId) {
        clearInterval(checkId);
        ws.peerId = peer.peerId;
        ws.connect();
      }
    }, 200);
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !ws.connected) ws.connect();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
