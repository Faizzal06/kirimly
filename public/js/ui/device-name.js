/**
 * Device-name editor — edit the device name shown to peers.
 */
import { setDeviceName, getDeviceInfo } from '../device-info.js';

export class DeviceNameEditor {
  constructor({ onChange } = {}) {
    this.onChange = onChange;
    this.badge = document.getElementById('topbar-device-name');
    this.nameField = this.badge?.querySelector('[data-field="device-name"]');
    this.modal = document.getElementById('modal-device-name');
    this.input = document.getElementById('device-name-input');
    this.form = this.modal?.querySelector('form');
    this.cancelBtn = this.modal?.querySelector('[data-action="cancel-device-name"]');

    this.setName(getDeviceInfo().deviceName);
    this._bind();
  }

  /** Update the topbar label without touching storage or the server. */
  setName(name) {
    if (this.nameField) this.nameField.textContent = name || 'Perangkat';
    this.badge?.setAttribute('title', `Ubah nama perangkat: ${name || 'Perangkat'}`);
  }

  _bind() {
    if (!this.badge || !this.modal || !this.input || !this.form) return;

    this.badge.addEventListener('click', () => {
      this.input.value = getDeviceInfo().deviceName;
      if (!this.modal.open) this.modal.showModal();
      this.input.focus();
      this.input.select();
    });

    this.cancelBtn?.addEventListener('click', () => {
      if (this.modal.open) this.modal.close();
    });

    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      const previous = getDeviceInfo().deviceName;
      const name = setDeviceName(this.input.value);
      this.setName(name);
      if (name !== previous && this.onChange) this.onChange(name);
      if (this.modal.open) this.modal.close();
    });
  }

  get name() {
    return getDeviceInfo().deviceName;
  }
}
