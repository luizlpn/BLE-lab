/*
 * NativeBleAdapter — embrulha @capacitor-community/bluetooth-le (BleClient).
 * Ganhos sobre o web: scan contínuo com RSSI, connect por deviceId sem lista do sistema,
 * e getServices enumerando TODOS os serviços (sem allowlist) -> exploração real / RE.
 */
import { BleClient, numbersToDataView, ScanMode } from '@capacitor-community/bluetooth-le';

const u8ToDataView = (bytes) => numbersToDataView(Array.from(bytes));

export class NativeBleAdapter {
  constructor() {
    this.isNative = true;
    this.supportsScan = true;
    this._ready = null;
    this._scanning = false;
  }

  async init() {
    if (!this._ready) {
      this._ready = BleClient.initialize({ androidNeverForLocation: true });
    }
    return this._ready;
  }

  async requestDevice(options = {}) {
    await this.init();
    const opts = {};
    if (options.namePrefix) opts.namePrefix = options.namePrefix;
    if (options.services && options.services.length) opts.services = options.services;
    const optional = [...(options.services || []), ...(options.optionalServices || [])];
    if (optional.length) opts.optionalServices = [...new Set(optional)];
    const device = await BleClient.requestDevice(opts);
    return { deviceId: device.deviceId, name: device.name || null };
  }

  async connect(deviceId, onDisconnect) {
    await this.init();
    await BleClient.connect(deviceId, (id) => { if (onDisconnect) onDisconnect(id); });
    return true;
  }

  async disconnect(deviceId) {
    try { await BleClient.disconnect(deviceId); } catch (_) {}
  }

  async write(deviceId, service, char, bytes) {
    await BleClient.write(deviceId, service, char, u8ToDataView(bytes));
  }

  async writeWithoutResponse(deviceId, service, char, bytes) {
    await BleClient.writeWithoutResponse(deviceId, service, char, u8ToDataView(bytes));
  }

  async read(deviceId, service, char) {
    return BleClient.read(deviceId, service, char); // DataView
  }

  async startNotifications(deviceId, service, char, onValue) {
    await BleClient.startNotifications(deviceId, service, char, (value) => onValue(value)); // DataView
  }

  async stopNotifications(deviceId, service, char) {
    try { await BleClient.stopNotifications(deviceId, service, char); } catch (_) {}
  }

  async getServices(deviceId) {
    const services = await BleClient.getServices(deviceId);
    return services.map((s) => ({
      uuid: s.uuid,
      characteristics: (s.characteristics || []).map((c) => ({
        uuid: c.uuid,
        properties: { ...c.properties },
        descriptors: (c.descriptors || []).map((d) => d.uuid),
      })),
    }));
  }

  async readDescriptor(deviceId, service, char, descriptor) {
    return BleClient.readDescriptor(deviceId, service, char, descriptor);
  }

  // ---- SCAN com RSSI (o grande ganho do nativo) ----
  get canScan() { return true; }

  async startScan(options = {}, onResult) {
    await this.init();
    const opts = { allowDuplicates: true, scanMode: ScanMode.SCAN_MODE_LOW_LATENCY };
    if (options.namePrefix) opts.namePrefix = options.namePrefix;
    if (options.services && options.services.length) opts.services = options.services;
    await BleClient.requestLEScan(opts, (r) => {
      onResult({
        deviceId: r.device && r.device.deviceId,
        name: (r.device && r.device.name) || r.localName || null,
        rssi: typeof r.rssi === 'number' ? r.rssi : null,
        txPower: typeof r.txPower === 'number' ? r.txPower : null,
      });
    });
    this._scanning = true;
  }

  async stopScan() {
    if (!this._scanning) return;
    try { await BleClient.stopLEScan(); } catch (_) {}
    this._scanning = false;
  }
}
