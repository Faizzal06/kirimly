/**
 * Peer-grid renderer — renders peer cards into local/remote groups.
 */
import { getOsIcon } from '../device-info.js';
import { formatFileSize, escapeHtml } from '../formatters.js';

export class PeerGrid {
  constructor({ onSendFile, onSendText }) {
    this.onSendFile = onSendFile;
    this.onSendText = onSendText;
    this.peers = [];
    this.selfNetworkId = null;

    this.emptyState = document.getElementById('empty-state');
    this.groups = document.getElementById('peer-groups');
    this.localContainer = document.getElementById('peer-group-local-container');
    this.remoteContainer = document.getElementById('peer-group-remote-container');
    this.localGrid = document.getElementById('peer-grid-local');
    this.remoteGrid = document.getElementById('peer-grid-remote');
    this.peerCount = document.getElementById('peer-count');
  }

  setSelfNetworkId(id) {
    this.selfNetworkId = id;
    this.render();
  }

  setPeers(peers) {
    this.peers = peers;
    this.render();
  }

  render() {
    const peers = this.peers;
    this.peerCount.textContent = `${peers.length} ditemukan`;

    if (peers.length === 0) {
      this.emptyState.hidden = false;
      this.groups.hidden = true;
      return;
    }

    this.emptyState.hidden = true;
    this.groups.hidden = false;

    const local = peers.filter((p) => this.selfNetworkId && p.networkId === this.selfNetworkId);
    const remote = peers.filter((p) => !this.selfNetworkId || p.networkId !== this.selfNetworkId);

    this._renderGroup(local, this.localContainer, this.localGrid);
    this._renderGroup(remote, this.remoteContainer, this.remoteGrid);
  }

  _renderGroup(list, container, grid) {
    if (list.length === 0) {
      container.hidden = true;
      grid.innerHTML = '';
      return;
    }
    container.hidden = false;
    container.querySelector('[data-field="local-count"], [data-field="remote-count"]')
      .textContent = String(list.length);

    grid.innerHTML = '';
    for (const peer of list) {
      grid.appendChild(this._createCard(peer));
    }
  }

  _createCard(peer) {
    const card = document.createElement('div');
    card.className = 'peer-card';
    card.dataset.peerId = peer.peerId;
    card.setAttribute('role', 'listitem');

    const isLocal = !!this.selfNetworkId && peer.networkId === this.selfNetworkId;
    const isMobile = peer.os === 'Android' || peer.os === 'iOS';
    const iconName = getOsIcon(peer.os);
    const rawName = peer.deviceName || `Device-${peer.peerId?.slice(0, 4).toUpperCase()}`;
    const name = escapeHtml(rawName);
    const peerId = escapeHtml(peer.peerId);
    const osLabel = escapeHtml(peer.os || 'Unknown OS');
    const browserLabel = escapeHtml(peer.browser || 'Unknown Browser');

    card.innerHTML = `
      <div class="peer-card-top">
        <div class="peer-avatar ${isMobile ? 'android' : ''}">
          <span class="material-symbols-outlined">${iconName}</span>
        </div>
        <div class="peer-badges">
          ${isLocal ? `<span class="peer-network-badge local"><span class="material-symbols-outlined" style="font-size:14px">wifi</span>LAN</span>` : ''}
          <span class="peer-status-badge">Tersedia</span>
        </div>
      </div>
      <div class="peer-info">
        <h3 class="peer-name" title="${peerId}">${name}</h3>
        <span class="peer-browser">${osLabel} · ${browserLabel}</span>
      </div>
      <div class="peer-card-actions">
        <button class="send-btn" type="button" data-action="send-file" title="Kirim file ke perangkat ini">
          <span class="material-symbols-outlined">upload_file</span><span>File</span>
        </button>
        <button class="send-btn send-text-btn" type="button" data-action="send-text" title="Kirim teks ke perangkat ini">
          <span class="material-symbols-outlined">content_paste</span><span>Teks</span>
        </button>
      </div>
      <input type="file" multiple class="hidden-file-input" />
    `;

    const fileInput = card.querySelector('.hidden-file-input');
    const dropOverlay = document.createElement('div');
    dropOverlay.className = 'drop-overlay';
    dropOverlay.hidden = true;
    dropOverlay.innerHTML = `
      <div class="drop-overlay-content">
        <span class="material-symbols-outlined drop-icon">download</span>
        <span>Lepaskan file di sini</span>
      </div>
    `;
    card.appendChild(dropOverlay);

    card.querySelector('[data-action="send-file"]').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const files = Array.from(e.target.files);
      if (files.length) this.onSendFile(peer.peerId, files);
      e.target.value = '';
    });

    card.querySelector('[data-action="send-text"]').addEventListener('click', () => {
      this.onSendText(peer.peerId, rawName);
    });

    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      card.classList.add('drag-over');
      dropOverlay.hidden = false;
    });
    card.addEventListener('dragleave', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      dropOverlay.hidden = true;
    });
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      dropOverlay.hidden = true;
      const files = Array.from(e.dataTransfer.files);
      if (files.length) this.onSendFile(peer.peerId, files);
    });

    return card;
  }
}
