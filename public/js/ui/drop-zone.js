/**
 * Drop-zone — full-page drag overlay that opens a peer picker on drop.
 */
import { formatFileSize, escapeHtml } from '../formatters.js';
import { getOsIcon } from '../device-info.js';

export class DropZone {
  constructor({ onPickPeer }) {
    this.onPickPeer = onPickPeer;
    this.peers = [];
    this.modal = document.getElementById('modal-drop-zone');

    this._overlay = document.createElement('div');
    this._overlay.className = 'page-drop-overlay';
    this._overlay.hidden = true;
    this._overlay.innerHTML = `
      <div class="page-drop-inner">
        <span class="material-symbols-outlined" style="font-size:3rem">download</span>
        <span>Lepaskan untuk mengirim ke perangkat</span>
      </div>
    `;
    document.body.appendChild(this._overlay);

    this._dragDepth = 0;
    this._bind();
  }

  setPeers(peers) { this.peers = peers; }

  _bind() {
    let dragTimeout = null;

    const resetDrag = () => {
      this._dragDepth = 0;
      this._overlay.hidden = true;
      if (dragTimeout) {
        clearTimeout(dragTimeout);
        dragTimeout = null;
      }
    };

    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      this._dragDepth++;
      this._overlay.hidden = false;
    });

    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      this._overlay.hidden = false;

      if (dragTimeout) clearTimeout(dragTimeout);
      dragTimeout = setTimeout(() => {
        resetDrag();
      }, 500);
    });

    window.addEventListener('dragleave', (e) => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      this._dragDepth--;
      if (this._dragDepth <= 0) {
        resetDrag();
      }
    });

    window.addEventListener('drop', (e) => {
      e.preventDefault();
      resetDrag();
      const files = e.dataTransfer ? Array.from(e.dataTransfer.files) : [];
      if (files.length) this._openPicker(files);
    });
  }

  _openPicker(files) {
    const fileList = this.modal.querySelector('[data-field="files"]');
    fileList.innerHTML = '';
    for (const f of files) {
      const li = document.createElement('li');
      const size = document.createElement('span');
      size.textContent = formatFileSize(f.size);
      li.innerHTML = `<span class="file-name"></span>`;
      li.querySelector('.file-name').textContent = f.name;
      li.appendChild(size);
      fileList.appendChild(li);
    }

    const peerListEl = this.modal.querySelector('[data-field="peers"]');
    peerListEl.innerHTML = '';
    if (this.peers.length === 0) {
      peerListEl.innerHTML = '<p class="drop-help">Belum ada perangkat lain terdeteksi.</p>';
    } else {
      for (const peer of this.peers) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'drop-peer';
        const name = peer.deviceName || `Device-${peer.peerId?.slice(0, 4).toUpperCase()}`;
        btn.innerHTML = `<span class="material-symbols-outlined">${getOsIcon(peer.os)}</span><span>${escapeHtml(name)}</span>`;
        btn.addEventListener('click', () => {
          if (this.modal.open) this.modal.close();
          this.onPickPeer(peer.peerId, files);
        });
        peerListEl.appendChild(btn);
      }
    }

    this.modal.querySelector('[data-action="cancel-drop"]').onclick = () => {
      if (this.modal.open) this.modal.close();
    };

    if (!this.modal.open) this.modal.showModal();
  }
}
