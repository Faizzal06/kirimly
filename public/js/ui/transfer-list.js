/**
 * Transfer-list renderer — aggregates transfers into batches.
 */
import { formatFileSize, formatSpeed, formatETA, getFileCategory, getCategoryIcon } from '../formatters.js';

export class TransferList {
  constructor() {
    this.root = document.getElementById('transfer-list');
    this.items = document.getElementById('transfer-items');
    this.clearBtn = document.getElementById('clear-completed-btn');
    this.transfers = [];

    this.clearBtn.addEventListener('click', () => {
      if (this.onClearCompleted) this.onClearCompleted();
    });
  }

  setOnClearCompleted(fn) { this.onClearCompleted = fn; }

  render(transfers) {
    this.transfers = transfers;

    if (transfers.length === 0) {
      this.root.hidden = true;
      return;
    }
    this.root.hidden = false;

    const hasCompleted = transfers.some((t) => t.status === 'completed' || t.status === 'error');
    this.clearBtn.hidden = !hasCompleted;

    const batches = this._aggregate(transfers);

    this.items.innerHTML = '';
    for (const batch of batches) {
      this.items.appendChild(this._renderBatch(batch, transfers));
    }
  }

  _aggregate(transfers) {
    const grouped = new Map();

    for (const t of transfers) {
      const existing = grouped.get(t.batchId);
      const transferredBytes = Math.min(
        t.fileSize,
        (t.fileSize * Math.max(0, t.progress || 0)) / 100
      );

      if (!existing) {
        grouped.set(t.batchId, {
          id: t.batchId,
          peerId: t.peerId,
          direction: t.direction,
          totalFiles: 1,
          totalBytes: t.fileSize,
          transferredBytes,
          completedFiles: t.status === 'completed' ? 1 : 0,
          failedFiles: t.status === 'error' ? 1 : 0,
          files: [t.id],
        });
        continue;
      }

      existing.totalFiles += 1;
      existing.totalBytes += t.fileSize;
      existing.transferredBytes += transferredBytes;
      existing.completedFiles += t.status === 'completed' ? 1 : 0;
      existing.failedFiles += t.status === 'error' ? 1 : 0;
      existing.files.push(t.id);
    }

    return Array.from(grouped.values())
      .map((batch) => {
        let status = 'waiting';
        const batchTransfers = transfers.filter((t) => t.batchId === batch.id);

        if (batch.failedFiles > 0 && batch.completedFiles + batch.failedFiles === batch.totalFiles) {
          status = batch.completedFiles > 0 ? 'partial' : 'error';
        } else if (batch.completedFiles === batch.totalFiles) {
          status = 'completed';
        } else if (batchTransfers.some((t) => t.status === 'transferring' || t.status === 'connecting')) {
          status = 'transferring';
        } else if (batchTransfers.some((t) => t.status === 'queued')) {
          status = 'queued';
        }

        return {
          ...batch,
          progress: batch.totalBytes > 0
            ? (batch.transferredBytes / batch.totalBytes) * 100
            : (batch.completedFiles === batch.totalFiles ? 100 : 0),
          status,
        };
      })
      .sort((a, b) => b.id.localeCompare(a.id));
  }

  _renderBatch(batch, transfers) {
    const wrap = document.createElement('div');
    wrap.className = `transfer-batch ${batch.status}`;
    wrap.style.marginBottom = '16px';

    const progress = Math.round(batch.progress || 0);
    const directionLabel = batch.direction === 'receive' ? '↓ Batch Masuk' : '↑ Batch Kirim';

    wrap.innerHTML = `
      <div class="transfer-item batch-summary">
        <div class="transfer-item-icon"><span class="material-symbols-outlined">folder</span></div>
        <div class="transfer-item-details">
          <div class="transfer-item-name">
            <span class="file-name">${batch.totalFiles} file</span>
            <span class="file-size">${formatFileSize(batch.totalBytes || 0)}</span>
          </div>
          <div class="transfer-item-meta">
            <span class="direction-badge ${batch.direction || 'send'}">${directionLabel}</span>
            <span class="transfer-speed">${batch.completedFiles || 0}/${batch.totalFiles} selesai</span>
            ${batch.failedFiles > 0 ? `<span class="transfer-error">✕ ${batch.failedFiles} gagal</span>` : ''}
          </div>
          <div class="progress-bar-wrapper">
            <div class="progress-bar-fill ${batch.status === 'completed' ? 'complete' : ''} ${batch.status === 'error' ? 'error' : ''}" style="width:${progress}%"></div>
          </div>
        </div>
        <div class="transfer-percentage">${progress}%</div>
      </div>
    `;

    for (const t of transfers.filter((x) => x.batchId === batch.id)) {
      wrap.appendChild(this._renderItem(t));
    }

    return wrap;
  }

  _renderItem(transfer) {
    const item = document.createElement('div');
    item.className = `transfer-item ${transfer.status}`;
    item.id = `transfer-${transfer.id}`;

    const category = getFileCategory(transfer.fileType, transfer.fileName);
    const iconName = getCategoryIcon(category);
    const progress = Math.round(transfer.progress);
    const isComplete = transfer.status === 'completed';
    const isError = transfer.status === 'error';
    const isWaiting = ['waiting', 'queued', 'connecting'].includes(transfer.status);

    const remainingBytes = transfer.fileSize - ((transfer.progress / 100) * transfer.fileSize);
    const eta = transfer.speed > 0 ? remainingBytes / transfer.speed : 0;

    item.innerHTML = `
      <div class="transfer-item-icon"><span class="material-symbols-outlined">${iconName}</span></div>
      <div class="transfer-item-details">
        <div class="transfer-item-name">
          <span class="file-name">${transfer.fileName}</span>
          <span class="file-size">${formatFileSize(transfer.fileSize)}</span>
        </div>
        <div class="transfer-item-meta">
          <span class="direction-badge ${transfer.direction}">${transfer.direction === 'send' ? '↑ Mengirim' : '↓ Menerima'}</span>
          ${transfer.status === 'waiting' ? '<span class="transfer-waiting">⏳ Menunggu persetujuan...</span>' : ''}
          ${transfer.status === 'queued' ? '<span class="transfer-waiting">⏳ Masuk antrean pengiriman...</span>' : ''}
          ${transfer.status === 'connecting' ? '<span class="transfer-waiting">⏳ Menyiapkan koneksi...</span>' : ''}
          ${transfer.status === 'transferring' ? `<span class="transfer-speed">${formatSpeed(transfer.speed)}</span><span class="transfer-eta">Estimasi: ${formatETA(eta)}</span>` : ''}
          ${isComplete ? '<span class="transfer-done">✓ Selesai</span>' : ''}
          ${isError ? `<span class="transfer-error">✕ ${transfer.error || 'Gagal'}</span>` : ''}
        </div>
        <div class="progress-bar-wrapper">
          <div class="progress-bar-fill ${isComplete ? 'complete' : ''} ${isError ? 'error' : ''}" style="width:${progress}%"></div>
        </div>
      </div>
      <div class="transfer-percentage">${progress}%</div>
      ${(isComplete || isError) ? '<button class="transfer-remove-btn" title="Tutup" aria-label="Tutup">✕</button>' : ''}
    `;

    const removeBtn = item.querySelector('.transfer-remove-btn');
    if (removeBtn) {
      removeBtn.addEventListener('click', () => {
        if (this.onRemove) this.onRemove(transfer.id);
      });
    }

    return item;
  }
}
