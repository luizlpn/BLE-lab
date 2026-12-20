/*
 * ProximityChart — série temporal de RSSI por dispositivo (canvas puro).
 * Uma linha por caixa, janela dos últimos WINDOW_MS. Linha subindo = aproximando.
 */
const WINDOW_MS = 60000;
const Y_MIN = -100, Y_MAX = -30; // dBm
const COLORS = ['#ff6a1a', '#5aa9ff', '#36d07f', '#ffd166', '#c792ea', '#ff5c5c', '#64e9ee', '#f78c6c', '#a0e85b', '#f06595'];

export class ProximityChart {
  constructor(canvas, legendEl) {
    this.canvas = canvas;
    this.legendEl = legendEl || null;
    this.ctx = canvas.getContext('2d');
    this.series = new Map(); // id -> { label, color, pts:[{t,v}] }
    this._colorIx = 0;
    this._resize();
    this._ro = new ResizeObserver(() => { this._resize(); this.draw(); });
    this._ro.observe(canvas);
  }

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth || 320, h = this.canvas.clientHeight || 180;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._w = w; this._h = h;
  }

  reset() { this.series.clear(); this._colorIx = 0; this.draw(); this._renderLegend(); }

  push(id, rssi, label) {
    if (id == null || typeof rssi !== 'number') return;
    let s = this.series.get(id);
    if (!s) { s = { label: label || String(id).slice(-6), color: COLORS[this._colorIx++ % COLORS.length], pts: [] }; this.series.set(id, s); this._renderLegend(); }
    else if (label && s.label !== label && !/^[0-9a-f]{6}$/i.test(label)) { s.label = label; this._renderLegend(); }
    const now = Date.now();
    s.pts.push({ t: now, v: rssi });
    const cut = now - WINDOW_MS;
    while (s.pts.length && s.pts[0].t < cut) s.pts.shift();
  }

  _x(t, now) { const left = 34, right = 6; return left + ((t - (now - WINDOW_MS)) / WINDOW_MS) * (this._w - left - right); }
  _y(v) { const top = 8, bot = 20; const cl = Math.max(Y_MIN, Math.min(Y_MAX, v)); return top + (1 - (cl - Y_MIN) / (Y_MAX - Y_MIN)) * (this._h - top - bot); }

  draw() {
    const ctx = this.ctx, w = this._w, h = this._h, now = Date.now();
    ctx.clearRect(0, 0, w, h);
    // grade + rótulos do eixo Y
    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.textBaseline = 'middle';
    for (let v = Y_MIN; v <= Y_MAX; v += 10) {
      const y = this._y(v);
      ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(34, y); ctx.lineTo(w - 6, y); ctx.stroke();
      ctx.fillStyle = '#9099a8'; ctx.textAlign = 'right';
      ctx.fillText('\u2212' + Math.abs(v), 30, y);
    }
    // eixo X (tempo): marcas a cada 15 s
    ctx.textAlign = 'center'; ctx.fillStyle = '#9099a8';
    for (let s = 0; s <= 60; s += 15) {
      const t = now - s * 1000, x = this._x(t, now);
      ctx.fillText(s === 0 ? 'agora' : '-' + s + 's', x, h - 9);
    }
    // linhas
    for (const s of this.series.values()) {
      if (s.pts.length < 1) continue;
      ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.beginPath();
      s.pts.forEach((p, i) => { const x = this._x(p.t, now), y = this._y(p.v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.stroke();
      // ponto final + valor
      const last = s.pts[s.pts.length - 1];
      const lx = this._x(last.t, now), ly = this._y(last.v);
      ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(lx, ly, 2.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  _renderLegend() {
    if (!this.legendEl) return;
    this.legendEl.innerHTML = [...this.series.values()]
      .map((s) => '<span><i style="background:' + s.color + '"></i>' + (s.label || '').replace(/[&<>]/g, '') + '</span>')
      .join('');
  }
}
