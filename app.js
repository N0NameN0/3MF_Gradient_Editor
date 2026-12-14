import { readZip, entryText, setEntry, writeZip } from './zip.js';
import { t, setLang, getLang, applyStatic, LANGS } from './i18n.js';
import {
  ALGOS, CURVES, mirrorZone, computeLayers, layersToRanges, countChanges, runZone, buildLayers,
  parseRangesXml, rangesToXml, runsToRanges, parseProjectSettings, parseModelSettings,
  collectMesh, parseBuildItems, round4, fmt,
} from './gradient.js';

const $ = s => document.querySelector(s);
const RANGES_PATH = 'Metadata/layer_config_ranges.xml';
const STORE_KEY = '3mfGradientEditor.v1';
const OLD_STORE_KEY = 'gradientBambu.v1';

// ---------------- état ----------------
const DEFAULT_COLORS = ['#00D2FF', '#FF6600', '#FFFFFF', '#000000'];

const newZone = (H, a = 1, b = 2) => ({
  z0: 0, z1: H, a, b, algo: 'bresenham', curve: 'linear', gamma: 2,
  pStart: 0, pEnd: 100, mirror: false, cell: 1, period: 8, align: 'center', lineWidth: 1, lineColor: 'B', seed: 1,
});

const state = {
  cfg: { height: 20, layerHeight: 0.2, firstLayer: 0.2, baseExtruder: 1, zones: [], omitBase: false },
  filaments: DEFAULT_COLORS.map(c => ({ color: c, type: '' })),
  sel: 0,
  // projet chargé
  file: null,      // {name, entries, models:Map, objects:[], ranges:Map, buildItems}
  objIndex: 1,
  layers: [],
};
state.cfg.zones.push(newZone(20));

function loadStore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_STORE_KEY) || 'null');
    if (s && s.cfg && Array.isArray(s.cfg.zones)) {
      Object.assign(state.cfg, s.cfg);
      state.cfg.zones = s.cfg.zones.map(z => ({ ...newZone(state.cfg.height), ...z }));
      if (Array.isArray(s.filaments) && s.filaments.length) state.filaments = s.filaments;
    }
  } catch { /* ignore */ }
}
function saveStore() {
  localStorage.setItem(STORE_KEY, JSON.stringify({ cfg: state.cfg, filaments: state.filaments }));
}

// ---------------- 3D ----------------
let viewer = null;
async function initViewer() {
  try {
    const { Viewer3D } = await import('./viewer3d.js');
    viewer = new Viewer3D($('#view3d'));
    updateMesh();
    refresh();
  } catch (e) {
    $('#view3d').innerHTML = `<p class="err small" style="padding:12px">${escapeHtml(t('preview.3dFail', { msg: e.message }))}</p>`;
  }
}

function boxMesh(w, d, h) {
  const x = w / 2, y = d / 2;
  const P = [-x, -y, 0, x, -y, 0, x, y, 0, -x, y, 0, -x, -y, h, x, -y, h, x, y, h, -x, y, h];
  const I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { positions: P, indices: I, zMin: 0, zMax: h };
}

function currentObjectMesh() {
  const f = state.file;
  if (!f) return null;
  const obj = f.objects.find(o => o.index === state.objIndex);
  if (!obj) return null;
  if (!obj.mesh) {
    const items = f.buildItems.filter(it => it.objectid === obj.id);
    const out = { positions: [], indices: [], zMin: Infinity, zMax: -Infinity };
    const cache = new Map();
    for (const it of items.length ? items.slice(0, 1) : [{ T: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] }]) {
      collectMesh(f.models, f.rootPath, obj.id, it.T, out, cache);
    }
    obj.mesh = out.positions.length ? out : null;
  }
  return obj.mesh;
}

function updateMesh() {
  if (!viewer) return;
  const m = currentObjectMesh();
  if (m) viewer.setMesh(m);
  else {
    const H = state.cfg.height;
    viewer.setMesh(boxMesh(Math.max(20, H * 0.6), Math.max(20, H * 0.6), H));
  }
}

// ---------------- couleurs ----------------
const hexToRgb = h => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  const n = m ? parseInt(m[1], 16) : 0x888888;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const extColor = e => (state.filaments[e - 1] || { color: '#888888' }).color;
const extRgb = e => hexToRgb(extColor(e));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgbStr = c => `rgb(${c[0]},${c[1]},${c[2]})`;

// ---------------- UI : fichier ----------------
async function loadFile(file) {
  const msg = $('#fileInfo');
  msg.className = 'muted small';
  msg.textContent = t('file.reading');
  try {
    const entries = await readZip(await file.arrayBuffer());
    const byName = n => entries.find(e => e.name === n);
    const models = new Map();
    for (const e of entries) if (/\.model$/i.test(e.name)) models.set(e.name, await entryText(e));
    const rootPath = models.has('3D/3dmodel.model') ? '3D/3dmodel.model' : [...models.keys()][0];
    if (!rootPath) throw new Error(t('file.noModel'));
    const buildItems = parseBuildItems(models.get(rootPath));

    const ps = byName('Metadata/project_settings.config');
    const proj = ps ? parseProjectSettings(await entryText(ps)) : null;
    const ms = byName('Metadata/model_settings.config');
    let objects = ms ? parseModelSettings(await entryText(ms)) : [];
    if (!objects.length) objects = buildItems.map((it, i) => ({ index: i + 1, id: it.objectid, name: t('file.objectN', { n: i + 1 }), extruder: 1 }));
    const rg = byName(RANGES_PATH);
    const ranges = parseRangesXml(rg ? await entryText(rg) : '');

    state.file = { name: file.name, entries, models, rootPath, buildItems, objects, ranges, proj };
    if (proj) {
      if (proj.colors.length) state.filaments = proj.colors.map((c, i) => ({ color: c.slice(0, 7), type: proj.types[i] || '' }));
      if (proj.layerHeight > 0) state.cfg.layerHeight = proj.layerHeight;
      if (proj.firstLayer > 0) state.cfg.firstLayer = proj.firstLayer;
    }

    const sel = $('#objSel');
    sel.innerHTML = objects.map(o => `<option value="${o.index}">${o.index} · ${escapeHtml(o.name)}</option>`).join('');
    $('#objRow').hidden = objects.length < 1;
    const nRanges = [...ranges.values()].reduce((s, r) => s + r.length, 0);
    state.file.nRanges = nRanges;
    renderFileInfo();
    $('#dropText').textContent = file.name;
    $('#dl3mf').disabled = false;
    selectObject(objects[0]?.index || 1, true);
  } catch (e) {
    console.error(e);
    msg.className = 'err small';
    msg.textContent = t('error', { msg: e.message });
  }
}

function renderFileInfo() {
  const f = state.file;
  if (!f) return;
  $('#fileInfo').className = 'muted small';
  $('#fileInfo').innerHTML = `<b>${escapeHtml(f.name)}</b> · ${escapeHtml(t('file.info', { objects: f.objects.length, filaments: state.filaments.length }))}` +
    (f.proj?.printer ? ` · ${escapeHtml(f.proj.printer)}` : '') +
    `<br>${escapeHtml(t('file.ranges', { n: f.nRanges }))}`;
}

function selectObject(index, fitZones) {
  state.objIndex = index;
  $('#objSel').value = String(index);
  const obj = state.file?.objects.find(o => o.index === index);
  if (obj) state.cfg.baseExtruder = obj.extruder || 1;
  const m = currentObjectMesh();
  if (m) {
    const H = round4(m.zMax - m.zMin);
    const old = state.cfg.height;
    state.cfg.height = H;
    if (fitZones) {
      // recale les zones qui couvraient toute l'ancienne hauteur
      for (const z of state.cfg.zones) {
        if (z.z1 >= old - 1e-6 || z.z1 > H) z.z1 = H;
        if (z.z0 >= H) z.z0 = 0;
      }
    }
  }
  updateMesh();
  renderSettings();
  renderZones();
  refresh();
}

// ---------------- UI : réglages ----------------
function extOptions(selected) {
  return state.filaments.map((f, i) =>
    `<option value="${i + 1}" ${i + 1 === +selected ? 'selected' : ''} style="background:${f.color};color:${lum(f.color) > 140 ? '#000' : '#fff'}">${i + 1} · ${f.color.toUpperCase()}${f.type ? ' ' + escapeHtml(f.type) : ''}</option>`).join('');
}
const lum = hex => { const [r, g, b] = hexToRgb(hex); return 0.299 * r + 0.587 * g + 0.114 * b; };

function renderSettings() {
  const c = state.cfg;
  $('#height').value = c.height;
  $('#layerHeight').value = c.layerHeight;
  $('#firstLayer').value = c.firstLayer;
  $('#baseExt').innerHTML = extOptions(c.baseExtruder);
  $('#omitBase').checked = !!c.omitBase;
  $('#filaments').innerHTML = state.filaments.map((f, i) =>
    `<label class="fil" title="${escapeHtml(t('print.filament', { n: i + 1 }))}"><input type="color" data-fil="${i}" value="${f.color}">${i + 1}</label>`).join('') +
    `<button class="btn tiny" id="addFil" title="${escapeHtml(t('print.addFil'))}">+</button>`;
}

function bindSettings() {
  const num = (id, key, min) => $(id).addEventListener('input', e => {
    const v = parseFloat(e.target.value);
    if (v >= min) { state.cfg[key] = v; refresh(); if (key === 'height' && !state.file) updateMesh(); }
  });
  num('#height', 'height', 0.05);
  num('#layerHeight', 'layerHeight', 0.01);
  num('#firstLayer', 'firstLayer', 0.01);
  $('#baseExt').addEventListener('change', e => { state.cfg.baseExtruder = +e.target.value; refresh(); });
  $('#omitBase').addEventListener('change', e => { state.cfg.omitBase = e.target.checked; refresh(); });
  $('#filaments').addEventListener('input', e => {
    const i = e.target.dataset.fil;
    if (i === undefined) return;
    state.filaments[+i].color = e.target.value;
    $('#baseExt').innerHTML = extOptions(state.cfg.baseExtruder);
    renderZones();
    refresh();
  });
  $('#filaments').addEventListener('click', e => {
    if (e.target.id !== 'addFil') return;
    state.filaments.push({ color: '#888888', type: '' });
    renderSettings(); renderZones(); refresh();
  });
  $('#objSel').addEventListener('change', e => selectObject(+e.target.value, true));
}

// ---------------- UI : zones ----------------
function renderZones() {
  const host = $('#zones');
  host.innerHTML = '';
  const tpl = $('#zoneTpl');
  state.cfg.zones.forEach((z, i) => {
    const el = tpl.content.firstElementChild.cloneNode(true);
    el.dataset.i = i;
    el.classList.toggle('sel', i === state.sel);
    applyStatic(el);
    el.querySelector('.zname').textContent = t('zone.name', { n: i + 1 });
    el.querySelectorAll('.extSel').forEach(s => { s.innerHTML = extOptions(z[s.dataset.k]); });
    el.querySelector('.algoSel').innerHTML = Object.entries(ALGOS).map(([k]) => `<option value="${k}">${escapeHtml(t('algo.' + k))}</option>`).join('');
    el.querySelector('.curveSel').innerHTML = Object.entries(CURVES).map(([k]) => `<option value="${k}">${escapeHtml(t('curve.' + k))}</option>`).join('');
    el.querySelectorAll('[data-k]').forEach(inp => {
      if (inp.type === 'checkbox') inp.checked = !!z[inp.dataset.k];
      else inp.value = z[inp.dataset.k];
      if (inp.type === 'number' && /z0|z1/.test(inp.dataset.k)) inp.step = state.cfg.layerHeight;
    });
    updateZoneCard(el, z);
    host.appendChild(el);
  });
}

function updateZoneCard(el, z) {
  const key = ALGOS[z.algo] ? z.algo : 'bresenham';
  const a = ALGOS[key];
  el.querySelector('.adesc').textContent = t(`algo.${key}.desc`);
  el.querySelectorAll('[data-p]').forEach(l => {
    const p = l.dataset.p;
    l.hidden = p === 'gamma' ? !/^gamma/.test(z.curve) : !a.params.includes(p);
  });
  el.querySelector('.swa').style.background = extColor(z.a);
  el.querySelector('.swb').style.background = extColor(z.b);
}

function bindZones() {
  const host = $('#zones');
  const onEdit = e => {
    const el = e.target.closest('.zone');
    const k = e.target.dataset.k;
    if (!el || !k) return;
    const z = state.cfg.zones[+el.dataset.i];
    const isNum = e.target.type === 'number' || k === 'a' || k === 'b';
    const v = e.target.type === 'checkbox' ? e.target.checked : isNum ? parseFloat(e.target.value) : e.target.value;
    if (isNum && !Number.isFinite(v)) return;
    z[k] = v;
    updateZoneCard(el, z);
    refresh();
  };
  host.addEventListener('input', onEdit);
  host.addEventListener('change', onEdit);
  host.addEventListener('focusin', e => selectZone(e.target.closest('.zone')));
  host.addEventListener('click', e => {
    const el = e.target.closest('.zone');
    if (!el) return;
    const i = +el.dataset.i;
    const zs = state.cfg.zones;
    const act = e.target.dataset.act;
    if (!act) { selectZone(el); return; }
    if (act === 'del') { zs.splice(i, 1); state.sel = Math.min(state.sel, zs.length - 1); }
    if (act === 'swap') { const z = zs[i]; [z.a, z.b] = [z.b, z.a]; }
    if (act === 'full') { zs[i].z0 = 0; zs[i].z1 = state.cfg.height; }
    if (act === 'mirrorDup') { zs.splice(i + 1, 0, mirrorZone(zs[i], state.cfg.height)); state.sel = i + 1; }
    if (act === 'up' && i > 0) { [zs[i - 1], zs[i]] = [zs[i], zs[i - 1]]; state.sel = i - 1; }
    if (act === 'down' && i < zs.length - 1) { [zs[i + 1], zs[i]] = [zs[i], zs[i + 1]]; state.sel = i + 1; }
    renderZones();
    refresh();
  });
  $('#addZone').addEventListener('click', () => {
    const zs = state.cfg.zones;
    const last = zs[zs.length - 1];
    const H = state.cfg.height;
    const z = last ? { ...last, z0: Math.min(last.z1, H), z1: H, a: last.b, b: last.b % state.filaments.length + 1 } : newZone(H);
    zs.push(z);
    state.sel = zs.length - 1;
    renderZones();
    refresh();
  });
}

function selectZone(el) {
  if (!el) return;
  const i = +el.dataset.i;
  if (i === state.sel) return;
  state.sel = i;
  document.querySelectorAll('.zone').forEach(z => z.classList.toggle('sel', +z.dataset.i === i));
  drawCompare();
}

// ---------------- calcul + rendu ----------------
function currentRunsXml() {
  const c = state.cfg;
  const runs = layersToRanges(state.layers, c.baseExtruder, c.omitBase);
  const map = new Map(state.file ? state.file.ranges : []);
  map.set(String(state.objIndex), runsToRanges(runs, c.layerHeight));
  return { runs, xml: rangesToXml(map) };
}

let raf = 0;
function refresh() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    state.layers = computeLayers(state.cfg);
    drawPreview();
    drawCompare();
    const { runs, xml } = currentRunsXml();
    $('#xml').value = xml;
    renderStats(runs);
    if (viewer) viewer.setLayers(state.layers.map(L => extRgb(L.ext)), state.cfg.firstLayer, state.cfg.layerHeight);
    saveStore();
  });
}

function setupCanvas(cv, w, h) {
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = w + 'px';
  cv.style.height = h + 'px';
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

const PV = { w: 300, h: 640, top: 26, bottom: 14, left: 40, colW: 70, gap: 14 };
function previewCols() {
  const cols = [{ key: 'target', label: t('preview.target') }, { key: 'result', label: t('preview.result') }];
  const existing = state.file?.ranges.get(String(state.objIndex));
  if (existing?.length) cols.push({ key: 'file', label: t('preview.file') });
  return cols;
}

function drawPreview() {
  const cols = previewCols();
  const W = PV.left + cols.length * (PV.colW + PV.gap) + 4;
  const ctx = setupCanvas($('#preview'), W, PV.h);
  const H = state.cfg.height;
  const plotH = PV.h - PV.top - PV.bottom;
  const y = z => PV.top + (1 - z / H) * plotH;
  ctx.clearRect(0, 0, W, PV.h);
  ctx.font = '11px system-ui, sans-serif';

  // règle
  ctx.fillStyle = '#8d95a3';
  ctx.strokeStyle = '#323843';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const step = niceStep(H / 12);
  for (let z = 0; z <= H + 1e-9; z += step) {
    const yy = Math.round(y(z)) + 0.5;
    ctx.fillText(fmt(z), PV.left - 6, yy);
    ctx.beginPath(); ctx.moveTo(PV.left - 3, yy); ctx.lineTo(W, yy); ctx.stroke();
  }

  const existing = state.file?.ranges.get(String(state.objIndex)) || [];
  cols.forEach((col, ci) => {
    const x = PV.left + 4 + ci * (PV.colW + PV.gap);
    ctx.fillStyle = '#e6e8ec';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(col.label, x + PV.colW / 2, 16);
    for (const L of state.layers) {
      let c;
      if (col.key === 'target') {
        if (L.zone < 0) c = extRgb(L.ext);
        else { const z = state.cfg.zones[L.zone]; c = mix(extRgb(z.a), extRgb(z.b), L.p); }
      } else if (col.key === 'result') c = extRgb(L.ext);
      else {
        const mid = (L.z0 + L.z1) / 2;
        const r = existing.find(r => mid >= r.min && mid < r.max);
        const ext = r ? parseInt((r.options.find(o => o[0] === 'extruder') || [0, state.cfg.baseExtruder])[1], 10) : state.cfg.baseExtruder;
        c = extRgb(ext);
      }
      const y0 = y(L.z1), y1 = y(L.z0);
      ctx.fillStyle = rgbStr(c);
      ctx.fillRect(x, y0 - 1, PV.colW, Math.max(0.5, y1 - y0) + 1);
    }
  });
  // bornes de zones
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = '#ffffffaa';
  state.cfg.zones.forEach(z => {
    for (const v of [z.z0, z.z1]) {
      if (v <= 0 || v >= H) continue;
      const yy = Math.round(y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(PV.left, yy); ctx.lineTo(W, yy); ctx.stroke();
    }
  });
  ctx.setLineDash([]);
}

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

const CMP_ALGOS = ['bresenham', 'pwm', 'frequency', 'freqSym', 'ordered', 'random'];
const CMP = { h: 340, top: 34, bottom: 22 };
let cmpGeom = null;
function drawCompare() {
  const cv = $('#compare');
  const z = state.cfg.zones[state.sel];
  const width = cv.parentElement.clientWidth - 28;
  const ctx = setupCanvas(cv, Math.max(300, width), CMP.h);
  ctx.clearRect(0, 0, cv.width, cv.height);
  $('#cmpZoneLabel').textContent = z ? t('cmp.zone', { n: state.sel + 1, z0: fmt(z.z0), z1: fmt(z.z1) }) : '';
  if (!z) return;
  const lay = buildLayers(state.cfg.height, state.cfg.firstLayer, state.cfg.layerHeight)
    .filter(([a, b]) => { const m = (a + b) / 2; return m >= z.z0 && m < z.z1; });
  const n = lay.length;
  if (!n) return;
  const W = Math.max(300, width);
  const colW = Math.min(110, (W - 10) / CMP_ALGOS.length - 10);
  const gap = (W - colW * CMP_ALGOS.length) / (CMP_ALGOS.length + 1);
  const plotH = CMP.h - CMP.top - CMP.bottom;
  const ca = extRgb(z.a), cb = extRgb(z.b);
  cmpGeom = { colW, gap };
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  CMP_ALGOS.forEach((k, i) => {
    const x = gap + i * (colW + gap);
    const { b } = runZone(z, n, k);
    let changes = 0;
    for (let j = 1; j < n; j++) if (b[j] !== b[j - 1]) changes++;
    for (let j = 0; j < n; j++) {
      const y0 = CMP.top + (1 - (j + 1) / n) * plotH;
      ctx.fillStyle = rgbStr(b[j] ? cb : ca);
      ctx.fillRect(x, y0 - 1, colW, plotH / n + 1);
    }
    if (k === z.algo) {
      ctx.strokeStyle = '#2fa4ff'; ctx.lineWidth = 3;
      ctx.strokeRect(x - 3, CMP.top - 3, colW + 6, plotH + 6);
      ctx.lineWidth = 1;
    }
    ctx.fillStyle = k === z.algo ? '#2fa4ff' : '#e6e8ec';
    ctx.fillText(t(`algo.${k}.short`), x + colW / 2, 14);
    ctx.fillStyle = '#8d95a3';
    ctx.fillText(t('cmp.changes', { n: changes }), x + colW / 2, 27);
    ctx.fillText(t('cmp.layers', { n }), x + colW / 2, CMP.h - 6);
  });
}

function renderStats(runs) {
  const L = state.layers;
  const per = new Map();
  for (const l of L) per.set(l.ext, (per.get(l.ext) || 0) + 1);
  const changes = countChanges(L);
  const rows = [...per.entries()].sort((a, b) => a[0] - b[0]).map(([e, n]) =>
    `<tr><td><span class="sw" style="background:${extColor(e)}"></span>${t('stats.extruder', { n: e })}</td><td>${t('stats.layersPct', { n, pct: (100 * n / L.length).toFixed(1) })}</td></tr>`).join('');
  const issues = [];
  const maxExt = state.filaments.length;
  state.cfg.zones.forEach((z, i) => {
    if (z.z1 <= z.z0) issues.push(t('issue.order', { n: i + 1 }));
    if (z.a > maxExt || z.b > maxExt) issues.push(t('issue.ext', { n: i + 1, max: maxExt }));
    if (z.z0 >= state.cfg.height) issues.push(t('issue.above', { n: i + 1 }));
  });
  $('#stats').innerHTML = `<table>
    <tr><td>${t('stats.layers')}</td><td>${L.length}</td></tr>
    <tr><td>${t('stats.changes')}</td><td><b>${changes}</b></td></tr>
    <tr><td>${t('stats.ranges')}</td><td>${runs.length}</td></tr>
    ${rows}
  </table>
  ${changes > 150 ? `<p class="warn small">${t('stats.tooMany')}</p>` : ''}
  ${issues.map(s => `<p class="warn small">${s}</p>`).join('')}`;
}

function bindHover() {
  const cv = $('#preview');
  cv.addEventListener('mousemove', e => {
    const r = cv.getBoundingClientRect();
    const yy = e.clientY - r.top;
    const H = state.cfg.height;
    const z = (1 - (yy - PV.top) / (PV.h - PV.top - PV.bottom)) * H;
    const i = state.layers.findIndex(L => z >= L.z0 && z < L.z1);
    if (i < 0) { $('#hover').textContent = ''; return; }
    const L = state.layers[i];
    $('#hover').textContent = t('hover.layer', { i: i + 1, z0: fmt(L.z0), z1: fmt(L.z1), ext: L.ext }) +
      (L.zone >= 0 ? t('hover.zone', { z: L.zone + 1, p: (L.p * 100).toFixed(0) }) : t('hover.base'));
  });
  cv.addEventListener('mouseleave', () => { $('#hover').textContent = ''; });
  $('#compare').addEventListener('click', e => {
    if (!cmpGeom) return;
    const x = e.clientX - $('#compare').getBoundingClientRect().left;
    const i = Math.floor((x - cmpGeom.gap / 2) / (cmpGeom.colW + cmpGeom.gap));
    const k = CMP_ALGOS[i];
    const z = state.cfg.zones[state.sel];
    if (!k || !z) return;
    z.algo = k;
    renderZones();
    refresh();
  });
  window.addEventListener('resize', () => drawCompare());
}

// ---------------- export ----------------
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function bindExport() {
  const msg = $('#exportMsg');
  $('#copyXml').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('#xml').value);
    msg.className = 'ok small';
    msg.textContent = t('export.copied');
  });
  $('#dlXml').addEventListener('click', () => {
    download(new Blob([$('#xml').value], { type: 'application/xml' }), 'layer_config_ranges.xml');
  });
  $('#dl3mf').addEventListener('click', async () => {
    if (!state.file) return;
    try {
      msg.className = 'muted small';
      msg.textContent = t('export.building');
      const { xml } = currentRunsXml();
      setEntry(state.file.entries, RANGES_PATH, xml);
      const blob = await writeZip(state.file.entries);
      const name = state.file.name.replace(/\.3mf$/i, '') + '_gradient.3mf';
      download(blob, name);
      msg.className = 'ok small';
      msg.textContent = t('export.done', { name, kb: (blob.size / 1024).toFixed(0) });
    } catch (e) {
      console.error(e);
      msg.className = 'err small';
      msg.textContent = t('error', { msg: e.message });
    }
  });
}

function bindFile() {
  const drop = $('#drop');
  $('#file').addEventListener('change', e => { if (e.target.files[0]) loadFile(e.target.files[0]); });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ---------------- langue + info ----------------
function bindLangInfo() {
  const sel = $('#langSel');
  sel.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  sel.value = getLang();
  sel.addEventListener('change', () => {
    setLang(sel.value);
    if (state.file) { $('#dropText').textContent = state.file.name; renderFileInfo(); }
    $('#exportMsg').textContent = '';
    renderSettings();
    renderZones();
    refresh();
  });
  $('#infoBtn').addEventListener('click', () => $('#infoBox').showModal());
  $('#infoBox').addEventListener('click', e => { if (e.target.id === 'infoBox') $('#infoBox').close(); });
}

// ---------------- init ----------------
applyStatic();
bindLangInfo();
loadStore();
renderSettings();
renderZones();
bindSettings();
bindZones();
bindHover();
bindExport();
bindFile();
refresh();
initViewer();

// accès console / tests
window.gradientEditor = { state, loadFile, refresh };
