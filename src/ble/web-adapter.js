/*
 * WebBleAdapter — embrulha navigator.bluetooth (comportamento atual do jbl-sweep.html).
 * Mantém o estado por deviceId para que o mesmo código sirva uma caixa só (Controle)
 * ou várias (Casa). SCAN com RSSI NÃO existe aqui — é limitação do Web Bluetooth no iOS.
 */
export class WebBleAdapter {
  constructor() {
    this.isNative = false;
    this.supportsScan = false;
    this._devs = new Map(); // deviceId -> { device, gatt, services:Map, chars:Map, notifies:Map }
  }

  async init() { /* nada a inicializar no web */ }

  _entry(deviceId) {
    const e = this._devs.get(deviceId);
    if (!e) throw new Error('dispositivo desconhecido: ' + deviceId);
    return e;
  }

  // options normalizadas: { namePrefix, services, optionalServices, acceptAllDevices }
  async requestDevice(options = {}) {
    if (!navigator.bluetooth) throw new Error('sem Web Bluetooth');
    const opts = {};
    if (options.namePrefix) opts.filters = [{ namePrefix: options.namePrefix }];
    else if (options.filters) opts.filters = options.filters;
    else opts.acceptAllDevices = true;
    const optional = [...(options.services || []), ...(options.optionalServices || [])];
    if (optional.length) opts.optionalServices = [...new Set(optional)];
    const device = await navigator.bluetooth.requestDevice(opts);
    this._devs.set(device.id, { device, gatt: null, services: new Map(), chars: new Map(), notifies: new Map() });
    return { deviceId: device.id, name: device.name || null };
  }

  async connect(deviceId, onDisconnect) {
    const e = this._entry(deviceId);
    if (onDisconnect) {
      const handler = () => { e.services.clear(); e.chars.clear(); e.notifies.clear(); e.gatt = null; onDisconnect(deviceId); };
      e.device.addEventListener('gattserverdisconnected', handler, { once: true });
    }
    e.gatt = await e.device.gatt.connect();
    return true;
  }

  async disconnect(deviceId) {
    const e = this._devs.get(deviceId);
    if (e && e.gatt) { try { e.gatt.disconnect(); } catch (_) {} }
  }

  async _service(deviceId, uuid) {
    const e = this._entry(deviceId);
    if (!e.gatt) throw new Error('não conectado');
    uuid = uuid.toLowerCase();
    if (e.services.has(uuid)) return e.services.get(uuid);
    const s = await e.gatt.getPrimaryService(uuid);
    e.services.set(uuid, s);
    return s;
  }

  async _char(deviceId, service, char) {
    const e = this._entry(deviceId);
    const key = service.toLowerCase() + '|' + char.toLowerCase();
    if (e.chars.has(key)) return e.chars.get(key);
    const s = await this._service(deviceId, service);
    const c = await s.getCharacteristic(char.toLowerCase());
    e.chars.set(key, c);
    return c;
  }

  async write(deviceId, service, char, bytes) {
    const c = await this._char(deviceId, service, char);
    await c.writeValue(bytes);
  }

  async read(deviceId, service, char) {
    const c = await this._char(deviceId, service, char);
    return c.readValue(); // DataView
  }

  async startNotifications(deviceId, service, char, onValue) {
    const e = this._entry(deviceId);
    const key = service.toLowerCase() + '|' + char.toLowerCase();
    const c = await this._char(deviceId, service, char);
    const handler = (ev) => onValue(ev.target.value); // DataView
    e.notifies.set(key, { c, handler });
    await c.startNotifications();
    c.addEventListener('characteristicvaluechanged', handler);
  }

  async stopNotifications(deviceId, service, char) {
    const e = this._entry(deviceId);
    const key = service.toLowerCase() + '|' + char.toLowerCase();
    const n = e.notifies.get(key);
    if (n) {
      try { n.c.removeEventListener('characteristicvaluechanged', n.handler); } catch (_) {}
      try { await n.c.stopNotifications(); } catch (_) {}
      e.notifies.delete(key);
    }
  }

  // Exploração genérica: lista serviços e características.
  // No WEB só volta o que estiver declarado em optionalServices (limitação da plataforma).
  async getServices(deviceId) {
    const e = this._entry(deviceId);
    if (!e.gatt) throw new Error('não conectado');
    const services = await e.gatt.getPrimaryServices();
    const out = [];
    for (const s of services) {
      let chars = [];
      try { chars = await s.getCharacteristics(); } catch (_) {}
      const cs = [];
      for (const c of chars) {
        // guarda o char no cache pra que adapter.read()/readDescriptor() o reusem
        e.chars.set(s.uuid.toLowerCase() + '|' + c.uuid.toLowerCase(), c);
        let descs = [];
        try { descs = (await c.getDescriptors()).map((d) => d.uuid); } catch (_) {}
        cs.push({ uuid: c.uuid, properties: { ...c.properties }, descriptors: descs });
      }
      out.push({ uuid: s.uuid, characteristics: cs });
    }
    return out;
  }

  async readDescriptor(deviceId, service, char, descriptor) {
    const c = await this._char(deviceId, service, char);
    const ds = await c.getDescriptors();
    const d = ds.find((x) => x.uuid.toLowerCase() === descriptor.toLowerCase());
    if (!d) throw new Error('descritor não encontrado');
    return d.readValue();
  }

  // SCAN não é suportado no web.
  get canScan() { return false; }
  async startScan() { throw new Error('scan com RSSI não existe no Web Bluetooth (use o app nativo)'); }
  async stopScan() { /* noop */ }
}
