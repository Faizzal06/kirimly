/**
 * main.js — app entry point. Wires the P2P engine to the UI.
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

function setStatus(connected) {
  const dot = document.getElementById('status-dot');
  const label = document.querySelector('#network-status [data-field="status-label"]');
  if (dot) dot.classList.toggle('online', !!connected);
  if (label) label.textContent = connected ? 'Terhubung' : 'Menghubungkan...';
}

function boot() {
  if (document.body?.dataset.page !== 'app') return;
  console.log('[Kirimly] web build:', document.body.dataset.build || 'dev');
  let deviceName = getDeviceInfo().deviceName;
  const peer = new PeerClient();
  const ws = new WSClient(null);
  const deviceNameEditor = new DeviceNameEditor({
    onChange: (name) => ws.updateDeviceName(name),
  });
  ws.onDeviceNameChange((name) => {
    deviceName = name;
    deviceNameEditor.setName(name);
  });
  const nativePeers = new Set();
  let rtc;
  let transferList;
  let dropZone;
  let modals;

  const transfer = new FileTransfer(
    (remotePeerId) => peer.connectToPeer(remotePeerId),
    (remotePeerId, data) => peer.sendToPeer(remotePeerId, data),
    {
      onTransfersChanged: (transfers) => transferList?.render(transfers),
      onToast: (msg, type) => toast.add(msg, type),
      getBufferedAmount: (remotePeerId) => peer.getBufferedAmount(remotePeerId),
      resetConnection: (remotePeerId) => peer.closeConnection(remotePeerId),
    }
  );

  // A died data channel must fail the active transfer (watchdog would
  // otherwise wait in silence).
  peer.onConnectionState((remotePeerId, state) => {
    if (state === 'closed' || state === 'failed') {
      transfer.handlePeerDisconnected(remotePeerId);
    }
  });

  const peerGrid = new PeerGrid({
    onSendFile: (peerId, files) => handleSendFile(peerId, files),
    onSendText: (peerId, name) => modals.showSendText(
      { peerId, deviceName: name },
      { onSend: (text) => sendText(peerId, text) }
    ),
  });

  transferList = new TransferList();
  transferList.setOnClearCompleted(() => transfer.clearCompleted());
  transferList.onRemove = (id) => transfer.removeTransfer(id);
  modals = new Modals({ toast });

  rtc = new KirimlyRTC({
    myPeerId: () => ws.peerId,
    sendSignal: (msg) => ws.sendSignal(msg),
    getIceServers: async () => (await (await fetch('/api/ice-servers')).json()).iceServers,
    onSeed: (files, batchId, peerId) => transfer.addIncomingTransfers(files, batchId, peerId),
    onProgress: (id, progress, speed) => transfer.updateIncomingTransfer(id, { progress, speed, status: 'transferring' }),
    onComplete: (id, blob, meta) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = meta.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      transfer.updateIncomingTransfer(id, { progress: 100, speed: 0, status: 'completed' });
      toast.add(`${meta.fileName} diterima!`, 'success');
    },
    onError: (id, error) => transfer.updateIncomingTransfer(id, { status: 'error', error: error?.message || 'Gagal', speed: 0 }),
    onText: (fromPeerId, text) => modals.showIncomingText(
      { fromPeerId, fromDeviceName: peerGrid.peers.find((p) => p.peerId === fromPeerId)?.deviceName || 'Perangkat', text },
      { onCopied: () => toast.add('Teks disalin ke clipboard!', 'success') }
    ),
  });

  peer.onData((fromPeerId, data) => transfer.handleIncomingData(fromPeerId, data));

  ws.onMessage((data) => {
    if (data.type === 'peer-list') {
      const activePeers = data.peers.filter((p) => p.peerId !== ws.peerId);
      nativePeers.clear();
      activePeers
        .filter((p) => p.clientType === 'native' || p.browser === 'Android WebView')
        .forEach((p) => nativePeers.add(p.peerId));
      peerGrid.setPeers(activePeers);
      dropZone?.setPeers(activePeers);
    } else if (data.type === 'self-network') {
      peerGrid.setSelfNetworkId(data.networkId);
    } else if (data.type === 'file-request') {
      const request = transfer.handleIncomingSignal(data);
      if (!request?.files?.length) return;
      modals.showIncomingFile(request, {
        onAccept: () => {
          const ids = request.files.map((f) => f.transferId);
          ws.sendSignal({
            type: 'file-response', batchId: request.batchId, targetPeerId: request.fromPeerId,
            accepted: true, acceptedTransferIds: ids, rejectedTransferIds: [],
          });
          if (nativePeers.has(request.fromPeerId)) {
            // Android is the WebRTC offerer. Do not enqueue this through
            // PeerJS; wait for Android's raw kirimly-files channel instead.
            rtc.seedIncoming(request.files, request.batchId, request.fromPeerId);
            rtc.waitForChannel(request.fromPeerId)
              .then(() => toast.add(`${ids.length} file diterima`, 'success'))
              .catch((error) => toast.add(error.message || 'Koneksi file gagal', 'error'));
          } else {
            // Web→web files arrive over PeerJS; the receiver only needs to
            // acknowledge. The transfer record is created on `file-start`.
            toast.add(`${ids.length} file diterima`, 'success');
          }
        },
        onReject: () => {
          const ids = request.files.map((f) => f.transferId);
          ws.sendSignal({
            type: 'file-response', batchId: request.batchId, targetPeerId: request.fromPeerId,
            accepted: false, acceptedTransferIds: [], rejectedTransferIds: ids,
          });
        },
      });
    } else if (data.type === 'file-response') {
      const acceptedIds = data.acceptedTransferIds || [];
      const rejectedIds = data.rejectedTransferIds || [];
      if (rejectedIds.length) transfer.rejectTransfers(rejectedIds);
      if (acceptedIds.length) {
        if (nativePeers.has(data.fromPeerId)) {
          startNativeSendToAndroid(data.fromPeerId, acceptedIds);
        } else {
          transfer.enqueueAcceptedTransfers(data.fromPeerId, acceptedIds);
        }
      }
    } else if (data.type === 'webrtc-signal') {
      rtc.handleSignal(data.fromPeerId, data.data);
    } else if (data.type === 'text-incoming') {
      modals.showIncomingText(
        { fromPeerId: data.fromPeerId, fromDeviceName: data.fromDeviceName, text: data.text },
        { onCopied: () => toast.add('Teks disalin ke clipboard!', 'success') }
      );
    }
  });

  async function handleSendFile(targetPeerId, files) {
    if (nativePeers.has(targetPeerId)) {
      const batch = transfer.requestSendBatch(targetPeerId, files);
      const ids = batch.files.map((f) => f.transferId);
      ws.sendSignal({
        type: 'file-request', batchId: batch.batchId, targetPeerId,
        files: batch.files, totalFiles: batch.totalFiles, totalBytes: batch.totalBytes,
        fromDeviceName: deviceName,
      });
      toast.add(`Menunggu persetujuan untuk ${batch.totalFiles} file...`, 'info');
      // Android will create the offer after accepting the request. Actual
      // sending starts from the file-response handler, not before acceptance.
      return;
    }

    try {
      const batch = transfer.requestSendBatch(targetPeerId, files);
      ws.sendSignal({
        type: 'file-request', batchId: batch.batchId, targetPeerId,
        files: batch.files, totalFiles: batch.totalFiles, totalBytes: batch.totalBytes,
        fromDeviceName: deviceName,
      });
      toast.add(`Menunggu persetujuan untuk ${batch.totalFiles} file...`, 'info');
    } catch (error) {
      toast.add(error.message || 'Gagal menyiapkan transfer file', 'error');
    }
  }

  async function startNativeSendToAndroid(remotePeerId, ids) {
    try {
      await rtc.waitForChannel(remotePeerId);
      for (const id of ids) {
        const file = transfer.getPendingFile(id);
        if (!file) continue;
        await rtc.sendFile(remotePeerId, file, id, (progress) => {
          transfer.updateIncomingTransfer(id, { progress, status: 'transferring' });
        });
        transfer.markTransferCompleted(id);
      }
    } catch (error) {
      toast.add(error.message || 'Koneksi WebRTC gagal', 'error');
    }
  }

  function sendText(targetPeerId, text) {
    ws.sendSignal({ type: 'text-send', targetPeerId, text, fromDeviceName: deviceName });
    toast.add('Teks terkirim!', 'success');
  }

  dropZone = new DropZone({ onPickPeer: (peerId, files) => handleSendFile(peerId, files) });
  ws.onConnectionChange((connected) => setStatus(connected));

  peer.init().then(() => {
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

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
