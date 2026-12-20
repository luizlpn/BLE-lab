import './style.css';
import {
  SVC, WRITE_UUID, NOTIFY_UUID, CNL_SVC, CNL_WRITE, CNL_NOTIFY,
  READ_EQ, POWEROFF_DD, POWEROFF_AA, READ_EQ_AA,
  toU8, hexToBytes, buf2hex, buf2ascii, freqLabel,
  extractEqValue, parseBands, ddSetFrame, parseAA, aaSetFrame, parseAaInfo, parseDdMac,
} from './protocol/jbl.js';
import { getBle } from './ble/adapter.js';
import { ProximityChart } from './rssi.js';

const ble = getBle();

/* ---------- utilidades ---------- */
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function waitFor(c, ms) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (c()) { clearInterval(iv); res(1); }
      else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error('sem resposta')); }
    }, 40);
  });
}
function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}
const setStatus = (t, cls = '') => { const s = $('status'); s.textContent = t; s.className = 'chip ' + cls; };

let glog = '';
function dlog(s) { const t = new Date().toLocaleTimeString(); glog += '[' + t + '] ' + s + '\n'; const el = $('gLog'); if (el) { el.value = glog; el.scrollTop = el.scrollHeight; } }
function plog(s) { const el = $('probeLog'); if (el) { el.value += s + '\n'; el.scrollTop = el.scrollHeight; } dlog(s); }

/* ---------- estado ---------- */
let activeId = null;   // alvo de IO atual (conexão da aba Controle OU caixa da Casa em processamento)
let ctrlId = null;     // conexão da aba Controle (null = desconectado)
let proto = null, curValue = null, curBands = null;
let lastRaw = null, lastAA = null, aaBuf = null, aaNeed = 0;
let macStr = null, battStr = null;
let manual = [];
let running = false, finding = false, sweeping = false, recon3 = false, identifying = false;
let curDevName = null, cnlReady = false;

const N = () => (curBands ? curBands.length : 0);
const enableEq = (on) => ['manualCard', 'loopCard', 'limitsCard', 'findCard', 'powerCard'].forEach((id) => $(id).classList.toggle('off', !on));
const enableProbe = (on) => ['probeCard', 'recon3Card'].forEach((id) => $(id).classList.toggle('off', !on));

/* ---------- navegação por abas ---------- */
document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('show', p.id === 'panel-' + t.dataset.tab));
  }));

/* ---------- notificação do canal .com ---------- */
function onComNotify(dv) {
  const v = extractEqValue(dv); if (v) lastRaw = v;
  const b = toU8(dv);
  if (b[0] === 0xaa && b[1] === 0x6d) { aaNeed = (b.length > 2 ? b[2] : 0) + 3; aaBuf = Array.from(b); }
  else if (aaBuf && aaBuf.length < aaNeed) { aaBuf.push(...b); }
  if (aaBuf && aaBuf.length >= aaNeed) { lastAA = new Uint8Array(aaBuf); }
  const info = parseAaInfo(b); if (info.mac) macStr = info.mac; if (info.batt) battStr = info.batt;
  const dm = parseDdMac(b); if (dm) macStr = dm;
  plog('← .com ' + buf2hex(dv) + '  |' + buf2ascii(dv) + '|');
}

/* ---------- escrita/leitura de ganhos (proto-dependente) ---------- */
async function writeGains(g) {
  if (!activeId) return;
  if (proto === 'aa') await ble.write(activeId, SVC, WRITE_UUID, aaSetFrame(g));
  else if (curValue) await ble.write(activeId, SVC, WRITE_UUID, ddSetFrame(curValue, curBands, g));
}
async function readGains() {
  if (proto === 'aa') { lastAA = null; await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(READ_EQ_AA)); await waitFor(() => lastAA, 2200); return parseAA(lastAA); }
  lastRaw = null; await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(READ_EQ)); await waitFor(() => lastRaw, 2200);
  const b = parseBands(lastRaw); return b ? b.map((x) => x.gain) : null;
}

function setManual(a, write = true) {
  manual = a.slice();
  manual.forEach((g, i) => { const sl = $('sl' + i); if (sl) sl.value = Math.max(-10, Math.min(10, g)); const vv = $('v' + i); if (vv) vv.textContent = (g > 0 ? '+' : '') + g; });
  if (write && activeId && !running) writeGains(manual).catch(() => {});
}
function buildPresets() {
  const n = N(), pr = $('presets'); pr.innerHTML = '';
  const P = {
    Flat: Array(n).fill(0),
    Grave: Array.from({ length: n }, (_, i) => (i < n / 3 ? 6 : 0)),
    'V-shape': Array.from({ length: n }, (_, i) => (i < n / 3 || i >= (2 * n) / 3 ? 6 : -4)),
    Agudo: Array.from({ length: n }, (_, i) => (i >= (2 * n) / 3 ? 6 : 0)),
    'Mais baixo': Array(n).fill(-6),
  };
  Object.keys(P).forEach((name) => { const b = document.createElement('button'); b.textContent = name; b.addEventListener('click', () => setManual(P[name])); pr.appendChild(b); });
}
function renderBands() {
  const el = $('bands'); el.innerHTML = '';
  curBands.forEach((b, i) => {
    const lbl = b.label || freqLabel(b.freq);
    const row = document.createElement('div'); row.className = 'band';
    row.innerHTML = `<label>${lbl}</label><input type="range" id="sl${i}" min="-10" max="10" step="1"><span class="val" id="v${i}"></span>`;
    el.appendChild(row);
    const sl = row.querySelector('input');
    sl.value = Math.max(-10, Math.min(10, Math.round(b.gain)));
    sl.addEventListener('input', () => { manual[i] = +sl.value; $('v' + i).textContent = (manual[i] > 0 ? '+' : '') + manual[i]; });
    sl.addEventListener('change', () => { if (activeId && !running) writeGains(manual).catch(() => {}); });
  });
  buildPresets();
  setManual(curBands.map((b) => Math.round(b.gain)), false);
}

/* ---------- conexão (aba Controle) ---------- */
function onCtrlDisconnect() {
  dlog('EVENTO desconectado (link caiu)');
  running = false; sweeping = false; recon3 = false; finding = false;
  ctrlId = null; activeId = null; cnlReady = false; curValue = null; curBands = null; proto = null;
  setStatus('desconectado'); enableEq(false); enableProbe(false);
  $('identify').disabled = true; $('readeq').disabled = true;
  $('findMinBtn').disabled = false; $('findMinStop').disabled = true;
  $('start').disabled = false; $('stop').disabled = true;
  $('sweepStart').disabled = false; $('sweepStop').disabled = true;
  $('recon3Start').disabled = false; $('recon3Stop').disabled = true;
  plog('(desconectado)');
}
$('connect').addEventListener('click', async () => {
  try {
    setStatus('procurando...'); dlog('=== CONECTAR ===');
    const { deviceId, name } = await ble.requestDevice({ namePrefix: 'JBL', optionalServices: [SVC, CNL_SVC] });
    curDevName = name || 'JBL'; dlog('escolhido: ' + (name || '(sem nome)') + ' id=' + deviceId);
    setStatus('conectando...'); dlog('connect()...');
    await ble.connect(deviceId, onCtrlDisconnect);
    ctrlId = deviceId; activeId = deviceId;
    dlog('conectado. ativando notify .com...');
    await ble.startNotifications(deviceId, SVC, NOTIFY_UUID, onComNotify);
    dlog('notify .com ativado');
    $('identify').disabled = false;
    await sleep(400);
    enableProbe(true); $('readeq').disabled = false;
    $('devinfo').textContent = (curDevName || 'JBL') + ' — conectada. Toque em \u201cLer EQ / detectar modelo\u201d.';
    setStatus('conectada: ' + (curDevName || 'JBL') + ' \u2014 toque em Ler EQ', 'on');
    dlog('conexão mínima estável. EQ e .cnl ficam sob demanda (não disparados no connect).');
  } catch (e) {
    ctrlId = null; activeId = null;
    setStatus('falhou: ' + (e.message || e), 'err'); dlog('ERRO conexão: ' + (e.name || '') + ' — ' + (e.message || e));
  }
});
async function ensureCnl() {
  if (cnlReady || !activeId) return cnlReady;
  try {
    await ble.startNotifications(activeId, CNL_SVC, CNL_NOTIFY, (dv) => plog('← .cnl ' + buf2hex(dv) + '  |' + buf2ascii(dv) + '|'));
    cnlReady = true; plog('.cnl ativado sob demanda');
  } catch (e) { cnlReady = false; plog('(.cnl indisponível: ' + (e.message || e) + ')'); }
  return cnlReady;
}

async function detectEq() {
  if (!ctrlId) { dlog('Ler EQ: desconectado.'); setStatus('desconectado', 'err'); return; }
  $('readeq').disabled = true; setStatus('lendo EQ...', 'on');
  proto = null; curValue = null; curBands = null;
  dlog('lendo EQ DD (READ_EQ)...'); lastRaw = null;
  try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(READ_EQ)); await waitFor(() => lastRaw, 1800); } catch (e) { dlog('READ_EQ DD erro/timeout: ' + (e.message || e)); }
  if (lastRaw) { const bands = parseBands(lastRaw); if (bands) { proto = 'dd'; curValue = lastRaw; curBands = bands; dlog('EQ DD OK: ' + bands.length + ' bandas'); } else dlog('resposta DD não parseou'); }
  if (!ctrlId) { dlog('link caiu durante a leitura de EQ — foi a leitura que derrubou. Reconecte.'); setStatus('caiu ao ler EQ (veja Log)', 'err'); return; }
  if (!proto) {
    dlog('tentando EQ AA (AA6C0100)...'); lastAA = null; aaBuf = null;
    try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(READ_EQ_AA)); await waitFor(() => lastAA, 1800); } catch (e) { dlog('AA6C0100 erro/timeout: ' + (e.message || e)); }
    if (lastAA) { const g = parseAA(lastAA); if (g) { proto = 'aa'; curBands = [{ label: 'Grave', gain: g[0] }, { label: 'Médio', gain: g[1] }, { label: 'Agudo', gain: g[2] }]; dlog('EQ AA OK'); } else dlog('AA6D não parseou'); }
  }
  if (!ctrlId) { setStatus('caiu ao ler EQ (veja Log)', 'err'); return; }
  if (!proto) {
    setStatus('conectada (EQ não reconhecido — use Sondar)', 'on'); dlog('proto não detectado');
    $('devinfo').textContent = 'EQ não reconhecido. Use a aba Sondar.';
    $('powerLead').textContent = 'Protocolo não detectado — o desligar pode não funcionar.'; $('readeq').disabled = false; return;
  }
  dlog('proto=' + proto);
  $('devinfo').textContent = (curDevName || 'JBL') + ' — ' + (proto === 'aa' ? 'Boombox 3 (AA): grave/médio/agudo' : curBands.length + ' bandas: ' + curBands.map((b) => freqLabel(b.freq)).join(', '));
  $('powerLead').textContent = proto === 'aa' ? 'Desligar (AA3400 — candidato achado na sondagem; confirme). A conexão deve cair.' : 'Desligar (tag 0x0011). A conexão deve cair; religue no botão físico.';
  renderBands(); enableEq(true); setStatus('conectada: ' + (curDevName || 'JBL'), 'on');
  dlog('EQ lido (proto=' + proto + '). Info (AA1100) agora é sob demanda.');
}
$('readeq').addEventListener('click', detectEq);

/* ---------- ler estado detalhado / info ---------- */
const fmtF = (x) => Math.round(x * 100) / 100;
async function dumpEq() {
  const out = $('eqdump');
  if (!ctrlId) { out.textContent = 'Desconectado — conecte primeiro.'; return; }
  if (running) { out.textContent = 'Pare o loop antes de ler.'; return; }
  out.textContent = 'lendo...';
  if (proto === 'dd' || !proto) {
    lastRaw = null; try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(READ_EQ)); await waitFor(() => lastRaw, 2000); } catch (e) {}
    if (lastRaw) {
      const v = lastRaw, dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
      let t = 'Protocolo: DD (Boombox 4 / Protocol 4)\n';
      t += 'EQ ID: ' + v[0] + '   CatState: ' + v[1] + '   Bandas: ' + v[2] + '\n';
      t += 'Calibração: ' + fmtF(dv.getFloat32(3, false)) + ' dB   SampleRate: ' + dv.getUint32(7, false) + ' Hz\n';
      t += 'Ganho L: ' + fmtF(dv.getFloat32(11, false)) + ' dB   Ganho R: ' + fmtF(dv.getFloat32(15, false)) + ' dB\n\n';
      const n = v[2];
      for (let i = 0; i < n; i++) { const b = 19 + i * 13; if (b + 13 > v.length) break; t += 'Banda ' + (i + 1) + ':  ' + Math.round(dv.getFloat32(b + 1, false)) + ' Hz   ganho ' + (dv.getFloat32(b + 5, false) > 0 ? '+' : '') + fmtF(dv.getFloat32(b + 5, false)) + ' dB   Q ' + fmtF(dv.getFloat32(b + 9, false)) + '   (tipo ' + v[b] + ')\n'; }
      t += '\nHex cru:\n' + buf2hex(v); out.textContent = t; return;
    }
  }
  if (proto === 'aa' || !proto) {
    lastAA = null; aaBuf = null; try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(READ_EQ_AA)); await waitFor(() => lastAA, 2000); } catch (e) {}
    if (lastAA) {
      const g = parseAA(lastAA);
      let t = 'Protocolo: AA (Boombox 3)\n';
      if (g) t += 'Grave: ' + (g[0] > 0 ? '+' : '') + g[0] + '\nMédio: ' + (g[1] > 0 ? '+' : '') + g[1] + '\nAgudo: ' + (g[2] > 0 ? '+' : '') + g[2] + '\n';
      else t += 'resposta não parseou.\n';
      t += '\nHex cru:\n' + buf2hex(lastAA); out.textContent = t; return;
    }
  }
  out.textContent = 'Sem resposta da caixa (nenhum EQ lido).';
}
$('dumpeq').addEventListener('click', dumpEq);

async function readInfo() {
  const out = $('eqdump');
  if (!ctrlId) { out.textContent = 'Desconectado.'; return; }
  if (proto !== 'aa') { out.textContent = 'Info por AA1100 só responde na família AA (Boombox 3).'; return; }
  if (running) { out.textContent = 'Pare o loop antes.'; return; }
  out.textContent = 'lendo info...'; macStr = null; battStr = null;
  try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes('AA1100')); await waitFor(() => macStr || battStr, 2000); } catch (e) {}
  let t = 'Info (AA1100):\n';
  t += 'Nome: ' + (curDevName || '?') + '\n';
  t += 'MAC: ' + (macStr || '(não lido)') + '\n';
  t += 'Bateria: ' + (battStr || '(não lido)') + '\n';
  out.textContent = t;
}
$('readinfo').addEventListener('click', readInfo);

/* ---------- achar mínimo real ---------- */
async function findMin() {
  if (!ctrlId || !proto) return;
  if (running) { $('findMinOut').textContent = 'Pare o loop antes.'; return; }
  if (finding) return;
  finding = true; $('findMinBtn').disabled = true; $('findMinStop').disabled = false;
  const out = $('findMinOut'), n = N();
  const start = +$('findStart').value, step = Math.abs(+$('findStep').value || 1) || 1, tol = 0.5;
  let bound = +$('findBound').value; if (isNaN(bound)) bound = -60;
  let cur = isNaN(start) ? -1 : start, lastOk = null, floor = null, saturou = false, guard = 0;
  out.textContent = 'descendo de ' + cur + ' (passo ' + step + ', limite ' + bound + ')...\n';
  while (finding && guard < 400 && cur >= bound) {
    guard++;
    try {
      await writeGains(new Array(n).fill(cur));
      await sleep(250);
      const g = await readGains();
      if (!g) { out.textContent += 'leitura falhou em ' + cur + ' — parando\n'; break; }
      const rb = g[0];
      out.textContent += 'enviei ' + cur + '  →  caixa devolveu ' + (Math.round(rb * 100) / 100) + '\n';
      out.scrollTop = out.scrollHeight;
      if (Math.abs(rb - cur) <= tol) { lastOk = cur; cur -= step; }
      else { floor = rb; saturou = true; break; }
    } catch (e) { out.textContent += 'erro/queda em ' + cur + ' — parando\n'; break; }
  }
  let setTo = null;
  if (saturou) { setTo = floor; out.textContent += '\n>>> Satura (mínimo real): ' + (Math.round(floor * 100) / 100) + '\n'; }
  else if (lastOk != null) { setTo = lastOk; out.textContent += '\n>>> Não saturou até o limite ' + bound + '. Esta caixa aceita qualquer valor na leitura (float — típico da Boombox 4/DD), o som é que satura. Deixei em ' + (Math.round(lastOk * 100) / 100) + '.\n'; }
  if (setTo != null && ctrlId) { try { await writeGains(new Array(n).fill(setTo)); setManual(new Array(n).fill(Math.round(setTo)), false); out.textContent += 'caixa deixada nesse valor.'; } catch (e) { out.textContent += '(não consegui reaplicar — ' + (e.message || e) + ')'; } }
  else if (setTo == null) out.textContent += '\nnão foi possível determinar.';
  finding = false; $('findMinBtn').disabled = false; $('findMinStop').disabled = true;
}
$('findMinBtn').addEventListener('click', findMin);
$('findMinStop').addEventListener('click', () => { finding = false; });

/* ---------- set-all, identify, limites, loop ---------- */
$('setallBtn').addEventListener('click', async () => {
  if (!N()) return;
  const v = +$('setall').value || 0, arr = new Array(N()).fill(v);
  setManual(arr, false);
  if (!activeId || !proto) return;
  if (running) { plog('[set-all] loop ativo — pare antes de ler'); return; }
  try {
    await writeGains(arr); await sleep(300);
    const g = await readGains(), cru = proto === 'aa' ? buf2hex(lastAA || []) : buf2hex(lastRaw || []);
    if (g) {
      plog('[set-all ' + (v > 0 ? '+' : '') + v + '] lido de volta: ' + g.map((x) => Math.round(x * 100) / 100).join(', ') + '   (cru: ' + cru + ')');
      setManual(g.map((x) => Math.round(x)), false);
      $('devinfo').textContent = (curDevName || 'JBL') + ' — set-all ' + (v > 0 ? '+' : '') + v + ' → caixa reporta: ' + g.map((x) => (x > 0 ? '+' : '') + (Math.round(x * 100) / 100)).join(', ');
    } else plog('[set-all ' + (v > 0 ? '+' : '') + v + '] leitura não parseou (cru: ' + cru + ')');
  } catch (e) { plog('[set-all] erro: ' + (e.message || e)); }
});

$('identify').addEventListener('click', async () => {
  if (!ctrlId || identifying) return;
  identifying = true; const prev = manual.slice();
  try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes('AA3100')); } catch (e) {}
  if (proto) {
    for (let k = 0; k < 4 && ctrlId; k++) { try { await writeGains(new Array(N()).fill(9)); await sleep(170); await writeGains(new Array(N()).fill(-9)); await sleep(170); } catch (e) { break; } }
    try { await writeGains(prev.length ? prev : new Array(N()).fill(0)); setManual(prev.length ? prev : new Array(N()).fill(0), false); } catch (e) {}
  }
  identifying = false;
});

async function probe(extreme, resId) {
  if (!ctrlId || running || !proto) return;
  $(resId).textContent = '...';
  try {
    await writeGains(new Array(N()).fill(extreme)); await sleep(250);
    const g = await readGains();
    plog('[limite] escrevi ' + (extreme > 0 ? '+' : '') + extreme + ' → readback cru: ' + (proto === 'aa' ? buf2hex(lastAA || []) : 'ganhos=' + (g || []).join(',')) + (g ? '  (banda1=' + g[0] + ')' : ''));
    $(resId).textContent = g ? ((g[0] > 0 ? '+' : '') + (Math.round(g[0] * 100) / 100)) : '?';
  } catch (e) { $(resId).textContent = 'falhou'; }
  setManual(new Array(N()).fill(0));
}
$('testMax').addEventListener('click', () => probe(60, 'resMax'));
$('testMin').addEventListener('click', () => probe(-60, 'resMin'));

$('start').addEventListener('click', async () => {
  if (!ctrlId || !proto || running) return;
  running = true; $('start').disabled = true; $('stop').disabled = false;
  const mx = +$('max').value, mn = +$('min').value, iv = Math.max(60, +$('interval').value);
  const show = (db) => { const n = $('now'); n.textContent = (db > 0 ? '+' : '') + db; n.style.color = db >= 0 ? 'var(--ok)' : 'var(--danger)'; };
  try { while (running) { await writeGains(new Array(N()).fill(mx)); show(mx); await sleep(iv); if (!running) break; await writeGains(new Array(N()).fill(mn)); show(mn); await sleep(iv); } } catch (e) { running = false; }
  $('start').disabled = false; $('stop').disabled = true;
});
$('stop').addEventListener('click', () => { running = false; });
$('flat').addEventListener('click', async () => { running = false; await sleep(50); if (N()) setManual(new Array(N()).fill(0)); });

$('powerOff').addEventListener('click', async () => {
  if (!ctrlId) { plog('conecte primeiro'); return; }
  const fr = proto === 'aa' ? POWEROFF_AA : POWEROFF_DD;
  try { plog('→ .com DESLIGAR ' + fr); await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(fr)); plog('(enviado — se a conexão cair, funcionou)'); } catch (e) { plog('erro: ' + (e.message || e)); }
});

/* ---------- Sondar ---------- */
$('probeSend').addEventListener('click', async () => {
  const ch = $('probeCh').value;
  if (ch === 'cnl') { const ok = await ensureCnl(); if (!ok) { plog('canal cnl indisponível'); return; } }
  if (!ctrlId) { plog('conecte primeiro'); return; }
  const hex = ($('probeHex').value || '').replace(/[^0-9a-fA-F]/g, '');
  if (hex.length < 2 || hex.length % 2) { plog('hex inválido'); return; }
  try {
    plog('→ ' + ch + ' ' + hex.toUpperCase());
    if (ch === 'cnl') await ble.write(activeId, CNL_SVC, CNL_WRITE, hexToBytes(hex));
    else await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(hex));
  } catch (e) { plog('erro: ' + (e.message || e)); }
});
$('listenCh').addEventListener('click', async () => { plog('(escutando 8 s — use a caixa agora)'); await sleep(8000); plog('(fim)'); });
$('sweepStart').addEventListener('click', async () => {
  const ch = $('probeCh').value;
  if (ch === 'cnl') { const ok = await ensureCnl(); if (!ok) { plog('canal cnl indisponível'); return; } }
  if (!ctrlId) { plog('conecte primeiro'); return; }
  const from = parseInt(($('sweepFrom').value || '0').replace(/[^0-9a-fA-F]/g, ''), 16), to = parseInt(($('sweepTo').value || '0').replace(/[^0-9a-fA-F]/g, ''), 16);
  if (!(from >= 0 && to >= from && to <= 0xffff)) { plog('faixa inválida'); return; }
  sweeping = true; $('sweepStart').disabled = true; $('sweepStop').disabled = false;
  plog('=== varredura ' + ch + ' ' + from.toString(16) + '..' + to.toString(16) + ' ===');
  for (let f = from; f <= to && sweeping; f++) {
    if (!ctrlId) { plog('conexão caiu — parando'); break; }
    const fl = (f & 0xff).toString(16).padStart(2, '0') + ((f >> 8) & 0xff).toString(16).padStart(2, '0');
    plog('→ feat ' + f.toString(16).padStart(4, '0').toUpperCase());
    try { if (ch === 'cnl') await ble.write(activeId, CNL_SVC, CNL_WRITE, hexToBytes('00DD010001000200' + fl)); else await ble.write(activeId, SVC, WRITE_UUID, hexToBytes('00DD010001000200' + fl)); }
    catch (e) { plog('  erro — parando (conexão?)'); break; }
    await sleep(120);
  }
  sweeping = false; $('sweepStart').disabled = false; $('sweepStop').disabled = true; plog('=== fim ===');
});
$('sweepStop').addEventListener('click', () => { sweeping = false; });
$('copyProbe').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('probeLog').value); $('copyProbe').textContent = 'Copiado ✓'; setTimeout(() => ($('copyProbe').textContent = 'Copiar log'), 1400); } catch (e) { $('probeLog').select(); } });

const AA_KNOWN = [['AA1100', 'info'], ['AA4100', 'firmware'], ['AA6C0100', 'ler EQ']];
$('recon3Start').addEventListener('click', async () => {
  if (!ctrlId) { plog('conecte primeiro'); return; }
  recon3 = true; $('recon3Start').disabled = true; $('recon3Stop').disabled = false;
  plog('===== SONDAGEM BOOMBOX 3 (AA) ' + new Date().toLocaleTimeString() + ' =====');
  plog('-- conhecidas --');
  for (const [hex, note] of AA_KNOWN) { if (!recon3 || !ctrlId) break; plog('→ ' + hex + '  (' + note + ')'); try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(hex)); } catch (e) { plog('  conexão caiu — parando'); recon3 = false; break; } await sleep(400); }
  plog('-- varredura AA cmd 00 --');
  for (let c = 0; c <= 0xff && recon3; c++) { if (!ctrlId) { plog('conexão caiu — parando'); break; } const hx = 'AA' + c.toString(16).padStart(2, '0') + '00'; plog('→ ' + hx); try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(hx)); } catch (e) { plog('  conexão caiu — parando'); break; } await sleep(120); }
  plog('-- varredura AA cmd 0100 --');
  for (let c = 0; c <= 0xff && recon3; c++) { if (!ctrlId) { plog('conexão caiu — parando'); break; } const hx = 'AA' + c.toString(16).padStart(2, '0') + '0100'; plog('→ ' + hx); try { await ble.write(activeId, SVC, WRITE_UUID, hexToBytes(hx)); } catch (e) { plog('  conexão caiu — parando'); break; } await sleep(120); }
  recon3 = false; $('recon3Start').disabled = false; $('recon3Stop').disabled = true; plog('===== FIM =====');
});
$('recon3Stop').addEventListener('click', () => { recon3 = false; });

/* ---------- Explorar ---------- */
const u16 = (x) => `0000${x}-0000-1000-8000-00805f9b34fb`;
const STD = ['1800', '1801', '1802', '1803', '1804', '1805', '1806', '1807', '1808', '1809', '180a', '180d', '180e', '180f', '1810', '1811', '1813', '1814', '1815', '1816', '1818', '1819', '181a', '181b', '181c', '181d', '181e', '181f', '1820', '1826', '1827', '1829', '183a', '1843', '1844', '1845', '1846', '1847', '1848', '1849', '184a', '184b', '184c', '184d', '184e', '184f', '1850', '1851', '1852', '1853', 'fe2c', 'fdab', 'febe'].map(u16);
const VENDOR = ['65786365-6c70-6f69-6e74-2e636f6d0000', '65786365-6c70-6f69-6e74-2e636e6c0000'];
const VENDORS = { 0x004c: 'Apple', 0x0006: 'Microsoft', 0x0075: 'Samsung', 0x00e0: 'Google', 0x0059: 'Nordic', 0x000f: 'Broadcom' };
let logText = '';
function elog(s) { logText += s + '\n'; const el = $('log'); el.value = logText; el.scrollTop = el.scrollHeight; }
function propStr(p) { return [['read', 'R'], ['write', 'W'], ['writeWithoutResponse', 'Wnr'], ['notify', 'N'], ['indicate', 'I']].filter(([k]) => p[k]).map(([, v]) => v).join(',') || '-'; }
function parseExtra() { return $('extra').value.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean).map((x) => (/^[0-9a-f]{4}$/.test(x) ? u16(x) : x)).filter((x) => /^[0-9a-f-]{8,36}$/.test(x)); }

$('exploreBtn').addEventListener('click', async () => {
  const optional = [...new Set([...STD, ...VENDOR, ...parseExtra()])];
  let did = null;
  try {
    elog('=== ' + new Date().toLocaleString() + ' ==='); elog('Solicitando...');
    const { deviceId, name } = await ble.requestDevice({ acceptAllDevices: true, optionalServices: optional });
    did = deviceId;
    elog('Dispositivo: ' + (name || '(sem nome)') + '  id=' + deviceId);
    await ble.connect(deviceId, () => {});
    const services = await ble.getServices(deviceId);
    elog('Serviços: ' + services.length + '\n');
    const notifiables = [];
    for (const s of services) {
      elog('SERVIÇO ' + s.uuid);
      for (const c of s.characteristics) {
        elog('  CHAR ' + c.uuid + '  [' + propStr(c.properties) + ']');
        if (c.properties.read) { try { const v = await ble.read(deviceId, s.uuid, c.uuid); elog('    valor: ' + buf2hex(v) + '   |' + buf2ascii(v) + '|'); } catch (e) { elog('    read falhou: ' + (e.message || e)); } }
        if (c.descriptors) { for (const du of c.descriptors) { try { const dv = await ble.readDescriptor(deviceId, s.uuid, c.uuid, du); elog('    desc ' + du + ': ' + buf2hex(dv)); } catch (e) {} } }
        if (c.properties.notify || c.properties.indicate) notifiables.push({ s: s.uuid, c: c.uuid });
      }
      elog('');
    }
    if ($('listen').checked && notifiables.length) {
      elog('Escutando 8 s...');
      for (const n of notifiables) { try { await ble.startNotifications(deviceId, n.s, n.c, (v) => elog('  NOTIFY ' + n.c + ': ' + buf2hex(v) + '  |' + buf2ascii(v) + '|')); } catch (e) {} }
      await sleep(8000);
      for (const n of notifiables) { try { await ble.stopNotifications(deviceId, n.s, n.c); } catch (e) {} }
      elog('Fim da escuta.');
    }
    try { await ble.disconnect(deviceId); } catch (e) {}
    elog('=== fim ===\n');
  } catch (e) { elog('ERRO: ' + (e.message || e)); if (did) { try { await ble.disconnect(did); } catch (_) {} } }
});
$('copyLog').addEventListener('click', async () => { try { await navigator.clipboard.writeText(logText); $('copyLog').textContent = 'Copiado ✓'; setTimeout(() => ($('copyLog').textContent = 'Copiar log'), 1400); } catch (e) { $('log').select(); } });
$('dlLog').addEventListener('click', () => { try { const blob = new Blob([logText || '(vazio)'], { type: 'text/plain' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'ble-log-' + Date.now() + '.txt'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500); } catch (e) { alert('Download bloqueado. Use Copiar log.'); } });

async function readStrSafe(deviceId, svc, chr) { try { const v = await ble.read(deviceId, svc, chr); return buf2ascii(v).replace(/[.\s]+$/, '').trim(); } catch (e) { return null; } }
$('idBtn').addEventListener('click', async () => {
  const R = $('idResult'); R.style.display = 'block'; R.textContent = 'procurando...';
  let did = null;
  try {
    const opts = { optionalServices: [...new Set([...STD, ...VENDOR])] };
    if ($('idFilter').value === 'jbl') opts.namePrefix = 'JBL'; else opts.acceptAllDevices = true;
    const { deviceId, name } = await ble.requestDevice(opts); did = deviceId;
    R.textContent = 'conectando...';
    await ble.connect(deviceId, () => {});
    const services = (await ble.getServices(deviceId)).map((s) => s.uuid.toLowerCase());
    let manu = null, model = null, pnp = null;
    const DI = u16('180a');
    manu = await readStrSafe(deviceId, DI, u16('2a29'));
    model = await readStrSafe(deviceId, DI, u16('2a24'));
    try { const v = await ble.read(deviceId, DI, u16('2a50')); pnp = v.getUint16(1, true); } catch (e) {}
    const has = (u) => services.some((x) => x.includes(u));
    const brand = manu || VENDORS[pnp] || (pnp ? 'vendor 0x' + pnp.toString(16) : 'desconhecida');
    let type = 'não identificado';
    if (model && /iphone|ipad|ipod/i.test(model)) type = 'celular/tablet Apple';
    else if (has('2e636f6d0000') || has('2e636e6c0000')) type = 'caixa ou fone JBL/Harman';
    else if (has('184f')) type = 'áudio com Auracast';
    else if (has('fd06') || (model && /\.bin/i.test(model))) type = 'IoT com OTA';
    else if (has('fe2c')) type = 'Fast Pair (fone/caixa/acessório)';
    try { await ble.disconnect(deviceId); } catch (e) {}
    R.innerHTML = '<b>' + esc(name || '(sem nome)') + '</b><br>Marca: ' + esc(brand) + (model ? '<br>Modelo: ' + esc(model) : '') + '<br>Provável: ' + type + '<br>Serviços: ' + services.length;
  } catch (e) { R.textContent = 'cancelado ou falhou: ' + (e.message || e); if (did) { try { await ble.disconnect(did); } catch (_) {} } }
});

/* ================= Modo casa (lote) ================= */
let casaDevs = [], casaActive = false, casaLogTxt = '', casaDoneIds = new Set();
function casaLog(s) { const ts = new Date().toLocaleTimeString(); casaLogTxt += '[' + ts + '] ' + s + '\n'; const el = $('casaLog'); el.textContent = casaLogTxt; el.scrollTop = el.scrollHeight; dlog('[casa] ' + s); }
function renderCasaList() {
  const el = $('casaList');
  if (!casaDevs.length) { el.innerHTML = '<div class="lead">nenhuma caixa cadastrada ainda.</div>'; return; }
  el.innerHTML = casaDevs.map((d, i) => '<div class="devinfo" style="margin-top:6px">' + (i + 1) + '. <b>' + esc(d.name) + '</b> — ' + d.status + (d.result && d.result !== '—' ? ' · valor ' + d.result : '') + '</div>').join('');
}
function casaClearGlobals() { activeId = null; proto = null; curValue = null; curBands = null; lastRaw = null; lastAA = null; aaBuf = null; aaNeed = 0; }
async function headlessExtreme(dir) {
  const n = N(); let cur = dir, lastOk = null, floor = null, guard = 0;
  while (guard < 300 && casaActive) {
    guard++;
    await writeGains(new Array(n).fill(cur)); await sleep(220); const g = await readGains(); if (!g) break; const rb = g[0];
    if (Math.abs(rb - cur) <= 0.5) { lastOk = cur; cur += dir; } else { floor = rb; break; }
  }
  const ext = floor != null ? floor : lastOk;
  if (ext != null && activeId) { try { await writeGains(new Array(n).fill(ext)); } catch (e) {} }
  return ext;
}
async function casaConnect(d) {
  try { await withTimeout(ble.connect(d.deviceId, () => {}), 4000); return true; }
  catch (e) { try { await ble.disconnect(d.deviceId); } catch (_) {} if (d.status !== 'feito' && d.status !== 'não controlável') d.status = 'fora de alcance'; return false; }
}
async function casaExploreUnknown(d, id) {
  if (!ble.supportsScan) return; // exploração ampla só é real no nativo
  try {
    casaLog('  → auto-exploração (desconhecido): enumerando serviços…');
    const svcs = await withTimeout(ble.getServices(id), 8000);
    for (const s of svcs) {
      casaLog('  SVC ' + s.uuid);
      for (const c of s.characteristics) {
        let line = '    CHAR ' + c.uuid + ' [' + propStr(c.properties) + ']';
        if (c.properties.read) { try { const v = await ble.read(id, s.uuid, c.uuid); line += ' = ' + buf2hex(v) + ' |' + buf2ascii(v) + '|'; } catch (_) {} }
        casaLog(line);
      }
    }
    casaLog('  → fim da exploração (' + d.name + '). Dump salvo no log (material de RE).');
  } catch (e) { casaLog('  → exploração falhou: ' + (e.message || e)); }
}
async function casaProcess(d) {
  const id = d.deviceId; activeId = id;
  try {
    await withTimeout(ble.startNotifications(id, SVC, NOTIFY_UUID, onComNotify), 4000);
    proto = null; curValue = null; curBands = null; lastRaw = null; lastAA = null; aaBuf = null;
    try { await ble.write(id, SVC, WRITE_UUID, hexToBytes(READ_EQ)); await waitFor(() => lastRaw, 1800); } catch (e) {}
    if (lastRaw) { const bb = parseBands(lastRaw); if (bb) { proto = 'dd'; curValue = lastRaw; curBands = bb; } }
    if (!proto) { lastAA = null; aaBuf = null; try { await ble.write(id, SVC, WRITE_UUID, hexToBytes(READ_EQ_AA)); await waitFor(() => lastAA, 1800); } catch (e) {} if (lastAA) { const g = parseAA(lastAA); if (g) { proto = 'aa'; curBands = [{ label: 'Grave', gain: g[0] }, { label: 'Médio', gain: g[1] }, { label: 'Agudo', gain: g[2] }]; } } }
    if (!proto) {
      d.status = 'não controlável'; d.result = 'EQ não reconhecido';
      casaLog(d.name + ': conectou mas EQ não reconhecido — provável PartyBox (Classic, não BLE) ou outra marca. Marcada, não retentada.');
      await casaExploreUnknown(d, id);
      try { await ble.disconnect(id); } catch (e) {} casaClearGlobals(); return;
    }
    casaLog(d.name + ': ' + (proto === 'aa' ? 'AA (3 bandas)' : curBands.length + ' bandas (DD)'));
    const mode = $('casaMode').value, n = N(); let res = null;
    if (mode === 'fixed') { const val = +$('casaFixed').value || 0; await writeGains(new Array(n).fill(val)); await sleep(250); const g = await readGains(); res = g ? Math.round(g[0] * 100) / 100 : val; }
    else { const ext = await headlessExtreme(mode === 'min' ? -1 : 1); res = ext == null ? '?' : Math.round(ext * 100) / 100; }
    d.status = 'feito'; d.result = String(res);
    casaLog(d.name + ': aplicado ✓  valor final = ' + res);
    try { await ble.disconnect(id); } catch (e) {} casaClearGlobals();
  } catch (e) { try { await ble.disconnect(id); } catch (_) {} d.status = 'falhou (queda)'; casaLog(d.name + ': caiu durante o ajuste (' + (e.message || e) + ')'); casaClearGlobals(); }
}

/* Casa manual (lista cadastrada) — funciona web e nativo */
async function casaRunManual() {
  if (!casaDevs.length) { casaLog('cadastre ao menos uma caixa primeiro.'); return; }
  const mode = $('casaMode').value;
  casaLog('=== INÍCIO (lista, modo=' + mode + (mode === 'fixed' ? ' ' + $('casaFixed').value : '') + ') ===');
  casaDevs.forEach((d) => { if (d.status === 'fora de alcance' || d.status === 'falhou (queda)') d.status = 'pendente'; });
  renderCasaList();
  let pass = 0;
  while (casaActive) {
    pass++;
    const fila = casaDevs.filter((d) => d.status === 'pendente' || d.status === 'fora de alcance' || d.status === 'falhou (queda)');
    if (!fila.length) { casaLog('todas tratadas. Fim.'); break; }
    if (pass > 500) { casaLog('limite de passes atingido — parando.'); break; }
    $('casaStatus').textContent = 'procurando caixas no alcance… (passe ' + pass + ')';
    const conns = await Promise.all(fila.map(async (d) => ({ d, ok: await casaConnect(d) })));
    renderCasaList();
    for (const c of conns) {
      if (!casaActive) { if (c.ok) { try { await ble.disconnect(c.d.deviceId); } catch (_) {} } continue; }
      if (!c.ok) continue;
      c.d.tries = (c.d.tries || 0) + 1;
      $('casaStatus').textContent = 'ajustando ' + c.d.name + '…'; renderCasaList();
      await casaProcess(c.d); renderCasaList();
    }
    if (casaActive) await sleep(400);
  }
}

/* Casa hands-free por scan (nativo): prioridade por proximidade + filtro de RSSI */
async function casaRunScan() {
  const thr = +$('casaRssi').value, filter = $('casaScanFilter').value;
  casaLog('=== INÍCIO (scan hands-free, limiar ' + thr + ' dBm, filtro ' + filter + ') ===');
  const seen = new Map(); // id -> {name, rssi, ts}
  const onR = (r) => {
    if (!r.deviceId) return;
    if (filter === 'jbl' && !(r.name && /jbl/i.test(r.name))) return;
    const prev = seen.get(r.deviceId);
    seen.set(r.deviceId, { name: r.name || (prev && prev.name) || null, rssi: r.rssi, ts: Date.now() });
  };
  const scanOpts = { namePrefix: filter === 'jbl' ? 'JBL' : undefined };
  await ble.startScan(scanOpts, onR);
  let scanning = true;
  while (casaActive) {
    await sleep(700);
    const now = Date.now();
    let best = null;
    for (const [id, info] of seen) {
      if (casaDoneIds.has(id)) continue;
      if (info.rssi == null || info.rssi < thr) continue;
      if (now - info.ts > 4000) continue;
      if (!best || info.rssi > best.info.rssi) best = { id, info };
    }
    if (!best) { $('casaStatus').textContent = 'varrendo… (nenhuma acima de ' + thr + ' dBm agora)'; continue; }
    // pausa o scan pra conectar/ajustar (mais estável), processa, retoma
    if (scanning) { try { await ble.stopScan(); } catch (_) {} scanning = false; }
    let entry = casaDevs.find((x) => x.deviceId === best.id);
    if (!entry) { entry = { deviceId: best.id, name: best.info.name || '(sem nome)', status: 'pendente', result: '—', tries: 0 }; casaDevs.push(entry); }
    renderCasaList();
    $('casaStatus').textContent = 'ajustando ' + entry.name + ' (' + best.info.rssi + ' dBm)…';
    const ok = await casaConnect(entry);
    if (ok) { entry.tries = (entry.tries || 0) + 1; await casaProcess(entry); }
    renderCasaList();
    if (entry.status === 'feito' || entry.status === 'não controlável') casaDoneIds.add(entry.deviceId);
    seen.delete(best.id); // relê sinal fresco ao retomar
    if (casaActive && !scanning) { try { await ble.startScan(scanOpts, onR); scanning = true; } catch (e) { casaLog('erro ao retomar scan: ' + (e.message || e)); break; } }
  }
  if (scanning) { try { await ble.stopScan(); } catch (_) {} }
}

async function casaRun() {
  if (casaActive) return;
  if (ctrlId) { casaLog('desconecte a caixa principal (aba Controle) antes de usar o modo casa.'); return; }
  const useScan = ble.supportsScan && $('casaUseScan') && $('casaUseScan').checked;
  if (!useScan && !casaDevs.length) { casaLog('cadastre ao menos uma caixa (ou ative o scan automático).'); return; }
  casaActive = true; $('casaStart').disabled = true; $('casaStop').disabled = false;
  try {
    if (useScan) await casaRunScan();
    else await casaRunManual();
  } catch (e) { casaLog('erro geral: ' + (e.message || e)); }
  casaActive = false; $('casaStart').disabled = false; $('casaStop').disabled = true; $('casaStatus').textContent = 'parado';
  casaLog('=== RESUMO ==='); casaDevs.forEach((d) => casaLog(d.name + ': ' + d.status + '  valor=' + d.result));
}
$('casaAdd').addEventListener('click', async () => {
  try {
    const { deviceId, name } = await ble.requestDevice({ namePrefix: 'JBL', optionalServices: [SVC, CNL_SVC] });
    if (casaDevs.some((d) => d.deviceId === deviceId)) { casaLog('já cadastrada: ' + (name || deviceId)); return; }
    casaDevs.push({ deviceId, name: name || 'JBL', status: 'pendente', result: '—', tries: 0 }); renderCasaList(); casaLog('cadastrada: ' + (name || deviceId));
  } catch (e) { casaLog('cadastro cancelado/erro: ' + (e.message || e)); }
});
$('casaStart').addEventListener('click', casaRun);
$('casaStop').addEventListener('click', () => { casaActive = false; casaLog('PARAR pedido — terminando após a caixa atual.'); });
$('casaCopy').addEventListener('click', () => { navigator.clipboard && navigator.clipboard.writeText(casaLogTxt); });
$('casaClear').addEventListener('click', () => { if (casaActive) { casaLog('pare antes de limpar.'); return; } casaDevs = []; casaLogTxt = ''; casaDoneIds = new Set(); $('casaLog').textContent = ''; renderCasaList(); });
$('casaMode').addEventListener('change', () => { $('casaFixedWrap').style.display = $('casaMode').value === 'fixed' ? '' : 'none'; });
renderCasaList();

/* ---------- Log global (aba Log) ---------- */
$('copyG').addEventListener('click', async () => { try { await navigator.clipboard.writeText(glog); $('copyG').textContent = 'Copiado ✓'; setTimeout(() => ($('copyG').textContent = 'Copiar tudo'), 1400); } catch (e) { $('gLog').select(); } });
$('clearG').addEventListener('click', () => { glog = ''; $('gLog').value = ''; });

/* ================= Radar (scan com RSSI) — só nativo ================= */
let scanActive = false, scanTimer = null, chart = null;
const scanSeen = new Map(); // id -> {name, rssi, ts}
const shortId = (id) => (id ? String(id).slice(-8) : '');
function bars(rssi) {
  let n = 0;
  if (rssi != null) { if (rssi >= -55) n = 4; else if (rssi >= -67) n = 3; else if (rssi >= -78) n = 2; else n = 1; }
  return '<span class="bars s' + n + '"><i style="height:4px"></i><i style="height:8px"></i><i style="height:12px"></i><i style="height:16px"></i></span>';
}
function renderScanList() {
  const thr = +$('scanThresh').value, el = $('scanList'), now = Date.now();
  const items = [...scanSeen.entries()].map(([id, i]) => ({ id, ...i })).filter((i) => now - i.ts < 6000).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
  if (!items.length) { el.innerHTML = '<div class="lead">nada ainda… (ande pela casa; aparece conforme anuncia)</div>'; return; }
  el.innerHTML = items.map((i) => {
    const near = i.rssi != null && i.rssi >= thr;
    return '<div class="scanItem' + (near ? ' near' : '') + '">'
      + '<div><div class="nm">' + esc(i.name || '(sem nome)') + '</div><div class="sub">' + shortId(i.id) + '</div></div>'
      + '<div class="rssi"><b>' + (i.rssi ?? '?') + '</b> dBm ' + bars(i.rssi) + '</div></div>';
  }).join('');
}
$('scanThresh').addEventListener('input', () => { const v = $('scanThresh').value; $('scanThreshVal').textContent = '\u2212' + Math.abs(v); $('scanThreshRv').textContent = '\u2212' + Math.abs(v); renderScanList(); });
$('scanStart').addEventListener('click', async () => {
  if (!ble.supportsScan) { dlog('scan com RSSI só existe no app nativo'); return; }
  if (scanActive) return;
  scanActive = true; $('scanStart').disabled = true; $('scanStop').disabled = false;
  scanSeen.clear(); if (chart) chart.reset();
  const filter = $('scanFilter').value;
  try {
    await ble.startScan({ namePrefix: filter === 'jbl' ? 'JBL' : undefined }, (r) => {
      if (!r.deviceId) return;
      if (filter === 'jbl' && !(r.name && /jbl/i.test(r.name))) return;
      const prev = scanSeen.get(r.deviceId);
      scanSeen.set(r.deviceId, { name: r.name || (prev && prev.name) || null, rssi: r.rssi, ts: Date.now() });
      if (r.rssi != null && chart) chart.push(r.deviceId, r.rssi, r.name || shortId(r.deviceId));
    });
    dlog('scan iniciado (filtro ' + filter + ')');
    scanTimer = setInterval(() => { renderScanList(); if (chart) chart.draw(); }, 800);
  } catch (e) { dlog('erro ao iniciar scan: ' + (e.message || e)); scanActive = false; $('scanStart').disabled = false; $('scanStop').disabled = true; }
});
$('scanStop').addEventListener('click', async () => { scanActive = false; clearInterval(scanTimer); try { await ble.stopScan(); } catch (_) {} $('scanStart').disabled = false; $('scanStop').disabled = true; dlog('scan parado'); });

/* ================= setup por plataforma ================= */
function wireNativeUi() {
  $('tabRadar').hidden = false;
  $('casaScanCard').hidden = false;
  chart = new ProximityChart($('rssiChart'), $('rssiLegend'));
  const syncCasaMode = () => {
    const useScan = $('casaUseScan').checked;
    $('casaManualCard').hidden = useScan;
  };
  $('casaUseScan').addEventListener('change', syncCasaMode);
  $('casaRssi').addEventListener('input', () => { const v = $('casaRssi').value; $('casaRssiVal').textContent = '\u2212' + Math.abs(v); $('casaRssiRv').textContent = '\u2212' + Math.abs(v); });
  syncCasaMode();
}
if (ble.supportsScan) {
  wireNativeUi();
} else {
  // web: remove a aba Radar e esconde o cartão de scan da Casa
  $('tabRadar').remove();
  $('casaManualLead').textContent = 'Cadastre cada JBL uma vez (um toque por caixa — o Safari/Bluefy exige). Depois clique Começar e ande pela casa: reconecta sozinho em cada uma no alcance e aplica o valor. (Scan com RSSI só no app nativo.)';
}
dlog('JBL Killer — ' + (ble.supportsScan ? 'app nativo (scan+RSSI disponível)' : 'web/Bluefy (sem scan)') + '. Pronto.');
