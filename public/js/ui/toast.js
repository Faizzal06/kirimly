/**
 * Toast notification system with an ARIA live region.
 */
let toastId = 0;

const ICONS = {
  success: 'check',
  error: 'close',
  info: 'info',
  warning: 'warning',
};

export class ToastManager {
  constructor(containerEl) {
    this.container = containerEl;
  }

  add(message, type = 'info', duration = 4000) {
    const id = ++toastId;
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', 'status');
    el.dataset.id = String(id);

    el.innerHTML = `
      <span class="toast-icon material-symbols-outlined" aria-hidden="true">${ICONS[type] || ICONS.info}</span>
      <span class="toast-message"></span>
      <button class="toast-close" aria-label="Tutup notifikasi">✕</button>
    `;
    el.querySelector('.toast-message').textContent = message;

    const remove = () => {
      el.classList.add('toast-exit');
      setTimeout(() => el.remove(), 300);
    };
    el.querySelector('.toast-close').addEventListener('click', remove);

    this.container.appendChild(el);
    if (duration > 0) setTimeout(remove, duration);
    return id;
  }
}

// Shared singleton
let _manager = null;
export function getToast() {
  if (!_manager) {
    _manager = new ToastManager(document.getElementById('toast-container'));
  }
  return _manager;
}
