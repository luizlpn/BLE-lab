/*
 * Protocolo JBL — portado FIEL de reference/jbl-sweep.html.
 * Só lógica pura (sem BLE, sem DOM). As duas gerações:
 *   AA  = Boombox 2/3 (família legada) — frames "AA <cmd> <len> <payload>", ganho int8, 3 bandas.
 *   DD  = Boombox 4 / "Protocol 4"     — frames 00DD..., EQ paramétrico 0x0E02, ganho f32 BE.
 */

/* ---- UUIDs do serviço de controle ("excelpoint.com") ---- */
export const SVC = '65786365-6c70-6f69-6e74-2e636f6d0000';
export const WRITE_UUID = '65786365-6c70-6f69-6e74-2e636f6d0002';
export const NOTIFY_UUID = '65786365-6c70-6f69-6e74-2e636f6d0001';
/* Segundo canal (.cnl), pouco usado */
export const CNL_SVC = '65786365-6c70-6f69-6e74-2e636e6c0000';
export const CNL_WRITE = '65786365-6c70-6f69-6e74-2e636e6c0002';
export const CNL_NOTIFY = '65786365-6c70-6f69-6e74-2e636e6c0001';

/* ---- Frames prontos ---- */
export const READ_EQ = '00DD020001000500010E0100FF';
export const POWEROFF_DD = '00DD020001000600110002000000';
export const POWEROFF_AA = 'AA3400';
export const READ_EQ_AA = 'AA6C0100';

/* ---- Utilidades de bytes ---- */
export function toU8(x) {
  if (x instanceof Uint8Array) return x;
  if (x instanceof DataView) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (Array.isArray(x)) return Uint8Array.from(x);
  return new Uint8Array(x || 0);
}
export const hexToBytes = (h) => new Uint8Array(h.replace(/[^0-9a-fA-F]/g, '').match(/../g).map((x) => parseInt(x, 16)));
export const buf2hex = (x) => [...toU8(x)].map((b) => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
export const buf2ascii = (x) => [...toU8(x)].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
export const freqLabel = (f) =>
  f >= 1000 ? ((Math.round(f / 100) / 10) + '').replace(/\.0$/, '') + ' kHz' : Math.round(f) + ' Hz';

/* ================= DD (Boombox 4 / 0E02 paramétrico) ================= */

/* Extrai o bloco de valor do EQ (feature 0x0E02) de uma notificação DD. */
export function extractEqValue(dv) {
  const b = toU8(dv);
  let fi = -1;
  for (let i = 0; i < b.length - 1; i++) {
    if (b[i] === 0x02 && b[i + 1] === 0x0e) { fi = i; break; }
  }
  if (fi < 0) return null;
  const vlen = b[fi + 2] | (b[fi + 3] << 8), vs = fi + 4;
  if (vs + vlen > b.length || vlen < 19) return null;
  return b.slice(vs, vs + vlen);
}

/* Decodifica o header + N bandas do bloco DD. Retorna [{freq,gain,gainOff}] ou null. */
export function parseBands(v) {
  if (!v || v.length < 19) return null;
  const n = v[2];
  if (n < 1 || n > 20) return null;
  const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
  const bands = [];
  for (let i = 0; i < n; i++) {
    const base = 19 + i * 13;
    if (base + 13 > v.length) return null;
    bands.push({ freq: dv.getFloat32(base + 1, false), gain: dv.getFloat32(base + 5, false), gainOff: base + 5 });
  }
  if (!bands.every((b) => b.freq >= 5 && b.freq <= 30000)) return null;
  return bands;
}

/* Monta o frame DD de SET reescrevendo os ganhos sobre o bloco lido (molde). */
export function ddSetFrame(curValue, curBands, g) {
  const v = curValue.slice(), dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
  curBands.forEach((b, i) => dv.setFloat32(b.gainOff, g[i], false));
  const p = new Uint8Array(4 + v.length);
  p[0] = 0x02; p[1] = 0x0e; p[2] = v.length & 0xff; p[3] = (v.length >> 8) & 0xff; p.set(v, 4);
  const fr = new Uint8Array(8 + p.length);
  fr.set([0, 0xdd, 2, 0, 1, 0, p.length & 0xff, (p.length >> 8) & 0xff], 0);
  fr.set(p, 8);
  return fr;
}

/* ============ AA (Boombox 3 — 3 bandas, perfil custom C1, ganho int8) ============ */

export function parseAA(b) {
  if (!b) return null;
  b = toU8(b);
  const s = (v) => (v > 127 ? v - 256 : v);
  // ganhos reais: bloco no formato do SET -> C1 03 01 g1 02 g2 03 g3
  for (let i = 2; i + 7 < b.length; i++) {
    if (b[i] === 0xc1 && b[i + 1] === 0x03 && b[i + 2] === 0x01 && b[i + 4] === 0x02 && b[i + 6] === 0x03)
      return [s(b[i + 3]), s(b[i + 5]), s(b[i + 7])];
  }
  // fallback: primeiro C1 (formato antigo)
  for (let i = 2; i < b.length; i++) {
    if (b[i] === 0xc1 && i + 7 < b.length) return [s(b[i + 3]), s(b[i + 5]), s(b[i + 7])];
  }
  return null;
}

export function aaSetFrame(g) {
  const sb = (x) => { let v = Math.round(x); if (v < 0) v += 256; return v & 0xff; };
  return new Uint8Array([0xaa, 0x6e, 0x08, 0xc1, 0x03, 0x01, sb(g[0]), 0x02, sb(g[1]), 0x03, sb(g[2])]);
}

/* ---- Parse de info AA (AA12 TLV): devolve {mac, batt} parciais a partir de 1 pacote ---- */
export function parseAaInfo(b) {
  b = toU8(b);
  const out = {};
  if (b[0] === 0xaa && b[1] === 0x12) {
    const tk = b[4], vl = (b[2] || 2) - 2;
    if (tk === 0x48 && b.length >= 5 + vl)
      out.mac = [...b.slice(5, 5 + vl)].map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
    if (tk === 0x44 && b.length > 5) out.batt = (b[5] & 0x7f) + '%';
  }
  return out;
}

/* ---- Parse de MAC embutido numa resposta DD ---- */
export function parseDdMac(b) {
  b = toU8(b);
  if (b[0] === 0x00 && b[1] === 0xdd) {
    for (let i = 2; i < b.length - 5; i++) {
      if (b[i] === 0x0a && b[i + 1] === 0x00 && b[i - 2] === 0x00 && b[i - 1] === 0x00 && (b[i + 2] | (b[i + 3] << 8)) === 6) {
        return [...b.slice(i + 4, i + 10)].map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
      }
    }
  }
  return null;
}
