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
    this.cancelBtn = this.modal.querySelector('[data-action="cancel-device-name"]');

    this._init();
  }

  _init() {
    const { deviceName } = getDeviceInfo();
    if (this.nameField) this.nameField.textContent = deviceName;

    this.badge?.addEventListener('click', () => {
      this.input.value = getDeviceInfo().deviceName;
      if (!this.modal.open) this.modal.showModal();
      this.input.focus();
    });

    this.cancelBtn.addEventListener('click', () => {
      if (this.modal.open) this.modal.close();
    });

    this.modal.querySelector('form').addEventListener('submit', () => {
      const name = setDeviceName(this.input.value);
      if (this.nameField) this.nameField.textContent = name;
      if (this.onChange) this.onChange(name);
      if (this.modal.open) this.modal.close();
    });
  }

  get name() {
    return getDeviceInfo().deviceName;
  }
}
