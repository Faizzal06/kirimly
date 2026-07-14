/**
 * Formatting utilities for sizes, speed, ETA, and file categories.
 */

export function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec === 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const k = 1024;
  const i = Math.floor(Math.log(bytesPerSec) / Math.log(k));
  return `${(bytesPerSec / Math.pow(k, i)).toFixed(2)} ${units[i]}`;
}

export function formatETA(seconds) {
  if (!seconds || seconds === Infinity || Number.isNaN(seconds)) return '—';
  if (seconds < 1) return '< 1s';

  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);

  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function getFileCategory(mimeType, fileName) {
  if (!mimeType && fileName) {
    const ext = fileName.split('.').pop().toLowerCase();
    const extMap = {
      pdf: 'document', doc: 'document', docx: 'document', txt: 'document', rtf: 'document',
      xls: 'spreadsheet', xlsx: 'spreadsheet', csv: 'spreadsheet',
      ppt: 'presentation', pptx: 'presentation',
      jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', svg: 'image', webp: 'image',
      mp4: 'video', mkv: 'video', avi: 'video', mov: 'video', webm: 'video',
      mp3: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio',
      zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive',
      js: 'code', py: 'code', html: 'code', css: 'code', json: 'code',
    };
    return extMap[ext] || 'file';
  }

  if (mimeType?.startsWith('image/')) return 'image';
  if (mimeType?.startsWith('video/')) return 'video';
  if (mimeType?.startsWith('audio/')) return 'audio';
  if (mimeType?.includes('pdf')) return 'document';
  if (mimeType?.includes('zip') || mimeType?.includes('compressed')) return 'archive';
  if (mimeType?.includes('text')) return 'document';
  return 'file';
}

const CATEGORY_ICONS = {
  document: 'description',
  spreadsheet: 'table_chart',
  presentation: 'slideshow',
  image: 'image',
  video: 'movie',
  audio: 'music_note',
  archive: 'folder_zip',
  code: 'code',
  file: 'draft',
};

export function getCategoryIcon(category) {
  return CATEGORY_ICONS[category] || 'draft';
}

export const CHUNK_SIZE = 256 * 1024;

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
