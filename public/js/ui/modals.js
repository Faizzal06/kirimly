/**
 * Modal controllers — incoming file, send text, incoming text.
 * Uses native <dialog> elements declared in partials/overlays.ejs.
 */
import { formatFileSize } from '../formatters.js';

export class Modals {
  constructor({ toast } = {}) {
    this.toast = toast;

    this.incomingFile = document.getElementById('modal-incoming-file');
    this.sendText = document.getElementById('modal-send-text');
    this.incomingText = document.getElementById('modal-incoming-text');

    this._currentIncomingFile = null;
    this._currentSendText = null; // { peerId, deviceName }
    this._currentIncomingText = null;

    this._wireSendText();
  }

  // ── Incoming file ──────────────────────────────────────────
  showIncomingFile(request, { onAccept, onReject }) {
    this._currentIncomingFile = { request, onAccept, onReject };
    const dlg = this.incomingFile;

    dlg.querySelector('[data-field="from-device"]').textContent =
      request.fromDeviceName || 'Sebuah perangkat';
    dlg.querySelector('[data-field="count"]').textContent =
      request.files.length > 1 ? `${request.files.length} file` : 'file';
    dlg.querySelector('[data-field="total-size"]').textContent =
      formatFileSize(request.totalBytes || 0);

    const list = dlg.querySelector('[data-field="files"]');
    list.innerHTML = '';
    for (const file of request.files) {
      const li = document.createElement('li');
      li.className = 'file-preview';
      li.innerHTML = `
        <div class="file-preview-icon"><span class="material-symbols-outlined">description</span></div>
        <div class="file-preview-info">
          <span class="file-preview-name"></span>
          <span class="file-preview-size"></span>
          ${file.fileType ? `<span class="file-preview-type"></span>` : ''}
        </div>
      `;
      li.querySelector('.file-preview-name').textContent = file.fileName;
      li.querySelector('.file-preview-size').textContent = formatFileSize(file.fileSize);
      if (file.fileType) li.querySelector('.file-preview-type').textContent = file.fileType;
      list.appendChild(li);
    }

    dlg.querySelector('[data-action="accept-file"]').onclick = () => this._acceptFile();
    dlg.querySelector('[data-action="reject-file"]').onclick = () => this._rejectFile();

    if (!dlg.open) dlg.showModal();
  }

  _acceptFile() {
    const ctx = this._currentIncomingFile;
    if (ctx) ctx.onAccept(ctx.request);
    this._currentIncomingFile = null;
    if (this.incomingFile.open) this.incomingFile.close();
  }

  _rejectFile() {
    const ctx = this._currentIncomingFile;
    if (ctx) ctx.onReject(ctx.request);
    this._currentIncomingFile = null;
    if (this.incomingFile.open) this.incomingFile.close();
  }

  // ── Send text ──────────────────────────────────────────────
  _wireSendText() {
    const dlg = this.sendText;
    const input = dlg.querySelector('#send-text-input');
    const charCount = dlg.querySelector('[data-field="char-count"]');
    const sendBtn = dlg.querySelector('[data-action="send-text"]');

    const refresh = () => {
      charCount.textContent = `${input.value.length} karakter`;
      sendBtn.disabled = input.value.trim().length === 0;
    };
    input.addEventListener('input', refresh);

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && input.value.trim()) {
        this._doSendText();
      }
    });

    dlg.querySelector('[data-action="paste-clipboard"]').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) input.value += text;
        refresh();
        input.focus();
      } catch { /* denied */ }
    });

    dlg.querySelector('[data-action="cancel-text"]').addEventListener('click', () => {
      if (dlg.open) dlg.close();
    });

    sendBtn.addEventListener('click', () => this._doSendText());
  }

  showSendText(target, { onSend }) {
    this._currentSendText = { onSend };
    this.sendText.querySelector('[data-field="target-device"]').textContent =
      target.deviceName || 'Perangkat';
    const input = this.sendText.querySelector('#send-text-input');
    input.value = '';
    this.sendText.querySelector('[data-field="char-count"]').textContent = '0 karakter';
    this.sendText.querySelector('[data-action="send-text"]').disabled = true;
    if (!this.sendText.open) this.sendText.showModal();
    input.focus();
  }

  _doSendText() {
    const ctx = this._currentSendText;
    const input = this.sendText.querySelector('#send-text-input');
    const text = input.value.trim();
    if (!text || !ctx) return;
    ctx.onSend(text);
    this._currentSendText = null;
    if (this.sendText.open) this.sendText.close();
  }

  // ── Incoming text ──────────────────────────────────────────
  showIncomingText(request, { onCopied } = {}) {
    this._currentIncomingText = request;
    const dlg = this.incomingText;
    dlg.querySelector('[data-field="from-device"]').textContent = request.fromDeviceName || 'Perangkat';
    dlg.querySelector('#incoming-text-content').textContent = request.text;
    dlg.querySelector('[data-field="char-count"]').textContent = `${request.text.length} karakter`;
    const copyLabel = dlg.querySelector('[data-field="copy-label"]');
    copyLabel.textContent = 'Salin';

    dlg.querySelector('[data-action="dismiss-text"]').onclick = () => {
      if (dlg.open) dlg.close();
    };

    dlg.querySelector('[data-action="copy-text"]').onclick = async () => {
      try {
        await navigator.clipboard.writeText(request.text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = request.text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      copyLabel.textContent = 'Tersalin!';
      if (onCopied) onCopied();
      setTimeout(() => { copyLabel.textContent = 'Salin'; }, 2000);
    };

    if (!dlg.open) dlg.showModal();
  }
}
