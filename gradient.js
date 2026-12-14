// Libellés : voir i18n.js (algo.<clé>, curve.<clé>)
// Calcul des couches, algorithmes de trame 1D, plages Bambu (layer_config_ranges.xml)

export const CURVES = {
  linear: { f: t => t },
  easeIn: { f: t => t * t },
  easeOut: { f: t => 1 - (1 - t) * (1 - t) },
  smooth: { f: t => t * t * (3 - 2 * t) },
  gamma: { f: (t, z) => Math.pow(t, z.gamma || 1) },
  gammaOut: { f: (t, z) => 1 - Math.pow(1 - t, z.gamma || 1) },
};

// Courbe qui donne le profil réfléchi : f'(t) = 1 - f(1 - t)
export const MIRROR_CURVE = { linear: 'linear', smooth: 'smooth', easeIn: 'easeOut', easeOut: 'easeIn', gamma: 'gammaOut', gammaOut: 'gamma' };

// Chaque algo reçoit p[] (densité de couleur B par cellule, 0..1) et renvoie bool[] (true = B)
export const ALGOS = {
  bresenham: {
    params: [],
    run(p) {
      let acc = 0;
      return p.map(v => { acc += v; if (acc >= 0.5) { acc -= 1; return true; } return false; });
    },
  },
  pwm: {
    params: ['period', 'align'],
    run(p, z) {
      const P = Math.max(1, z.period | 0);
      const out = new Array(p.length).fill(false);
      for (let b = 0; b < p.length; b += P) {
        const len = Math.min(P, p.length - b);
        let m = 0;
        for (let i = 0; i < len; i++) m += p[b + i];
        m /= len;
        const nb = Math.round(m * len);
        let s = 0;
        if (z.align === 'center') s = Math.floor((len - nb) / 2);
        else if (z.align === 'end') s = len - nb;
        for (let i = 0; i < nb; i++) out[b + s + i] = true;
      }
      return out;
    },
  },
  frequency: {
    params: ['lineWidth', 'lineColor'],
    run(p, z) {
      const lineA = z.lineColor === 'A';
      const q = lineA ? p.map(v => 1 - v) : p;
      const res = frequencyRun(q, Math.max(1, z.lineWidth | 0));
      return lineA ? res.map(v => !v) : res;
    },
  },
  freqSym: {
    params: ['lineWidth'],
    run(p, z) {
      const W = Math.max(1, z.lineWidth | 0);
      const lo = frequencyRun(p.map(v => Math.min(v, 0.5)), W);
      const hi = frequencyRun(p.map(v => 1 - Math.max(v, 0.5)), W).map(v => !v);
      return p.map((v, i) => (v < 0.5 ? lo[i] : hi[i]));
    },
  },
  ordered: {
    params: ['period'],
    run(p, z) {
      const th = bayer1D(Math.max(1, z.period | 0));
      return p.map((v, i) => v > th[i % th.length]);
    },
  },
  random: {
    params: ['seed'],
    run(p, z) {
      const r = mulberry32(z.seed | 0);
      return p.map(v => r() < v);
    },
  },
  threshold: {
    params: [],
    run(p) { return p.map(v => v >= 0.5); },
  },
  solid: {
    params: [],
    run(p) { return p.map(() => false); },
  },
};

function frequencyRun(p, W) {
  const n = p.length;
  const out = new Array(n).fill(false);
  // Chaque période contient exactement W cellules de densité cumulée :
  // on étend la période jusqu'à ce que la somme des p atteigne W, puis on centre la ligne dedans.
  // Le surplus d'une période est reporté sur la suivante (diffusion d'erreur).
  let pos = 0, carry = 0;
  while (pos < n) {
    let acc = carry, e = pos;
    while (e < n && acc < W - 1e-9) acc += p[e++];
    if (acc < W - 1e-9 && acc < W / 2) break; // dernière période trop peu dense
    carry = acc - W;
    const L = e - pos;
    const start = pos + Math.max(0, Math.floor((L - W) / 2));
    for (let i = start; i < Math.min(n, start + W); i++) out[i] = true;
    pos = e;
  }
  return out;
}

function bayer1D(N) {
  // seuils dans ]0,1[ ; bit-reversal si N puissance de 2, sinon séquence du nombre d'or
  const idx = [...Array(N).keys()];
  let rank;
  if ((N & (N - 1)) === 0) {
    const bits = Math.log2(N);
    rank = idx.map(i => {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      return r;
    });
  } else {
    const phi = (Math.sqrt(5) - 1) / 2;
    const vals = idx.map(i => (i * phi) % 1);
    const order = [...idx].sort((a, b) => vals[a] - vals[b]);
    rank = new Array(N);
    order.forEach((i, r) => { rank[i] = r; });
  }
  return rank.map(r => (r + 0.5) / N);
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const round4 = v => Math.round(v * 10000) / 10000;
export const fmt = v => String(round4(v));

/** Liste des couches [z0, z1] selon la hauteur de 1re couche et de couche. */
export function buildLayers(H, h0, h) {
  const L = [];
  if (!(H > 0) || !(h > 0) || !(h0 > 0)) return L;
  let z = Math.min(h0, H);
  L.push([0, round4(z)]);
  let i = 1;
  while (z < H - 1e-6 && i < 100000) {
    const t = Math.min(round4(h0 + i * h), H);
    L.push([round4(z), round4(t)]);
    z = t;
    i++;
  }
  return L;
}

/**
 * Densité de B par cellule, dans l'ordre de calcul du motif.
 * Normal : cellule 0 = bas de la zone. Miroir : cellule 0 = haut de la zone.
 */
export function zoneDensities(zone, nCells) {
  const curve = CURVES[zone.curve] || CURVES.linear;
  const p0 = zone.pStart / 100, p1 = zone.pEnd / 100;
  const out = new Array(nCells);
  for (let c = 0; c < nCells; c++) {
    let t = nCells === 1 ? 0.5 : c / (nCells - 1);
    if (zone.mirror) t = 1 - t;
    const v = p0 + (p1 - p0) * curve.f(t, zone);
    // arrondi pour qu'une zone et son miroir donnent exactement le même motif
    out[c] = Math.min(1, Math.max(0, Math.round(v * 1e9) / 1e9));
  }
  return out;
}

/** Applique un algorithme à une zone de n couches. Renvoie {b:bool[], p:number[]} par couche. */
export function runZone(zone, n, algoKey = zone.algo) {
  const k = Math.max(1, zone.cell | 0);
  const nCells = Math.ceil(n / k);
  const pc = zoneDensities(zone, nCells);
  const bc = (ALGOS[algoKey] || ALGOS.bresenham).run(pc, zone);
  const b = new Array(n), p = new Array(n);
  for (let j = 0; j < n; j++) {
    // en miroir, le motif (cellules, blocs, alignement) part du haut de la zone
    const c = Math.floor((zone.mirror ? n - 1 - j : j) / k);
    b[j] = !!bc[c];
    p[j] = pc[c];
  }
  return { b, p };
}

/** Zone symétrique de `z` par rapport à son bord haut (même motif, reflété). */
export function mirrorZone(z, maxH) {
  const h = z.z1 - z.z0;
  return {
    ...z,
    z0: z.z1,
    z1: round4(Math.min(maxH, z.z1 + h)),
    pStart: z.pEnd,
    pEnd: z.pStart,
    curve: MIRROR_CURVE[z.curve] || z.curve,
    mirror: !z.mirror,
  };
}

/** Calcule l'extrudeur de chaque couche. */
export function computeLayers(cfg) {
  const layers = buildLayers(cfg.height, cfg.firstLayer, cfg.layerHeight).map(([z0, z1]) => ({
    z0, z1, ext: cfg.baseExtruder, zone: -1, p: null,
  }));
  cfg.zones.forEach((zone, zi) => {
    const idx = [];
    layers.forEach((L, i) => {
      const mid = (L.z0 + L.z1) / 2;
      if (L.zone === -1 && mid >= zone.z0 && mid < zone.z1) idx.push(i);
    });
    if (!idx.length) return;
    const { b, p } = runZone(zone, idx.length);
    idx.forEach((li, j) => {
      const L = layers[li];
      L.zone = zi;
      L.p = p[j];
      L.ext = b[j] ? zone.b : zone.a;
    });
  });
  return layers;
}

/** Fusionne les couches consécutives de même extrudeur en plages. */
export function layersToRanges(layers, base, omitBase) {
  const runs = [];
  for (const L of layers) {
    const last = runs[runs.length - 1];
    if (last && last.ext === L.ext) last.z1 = L.z1;
    else runs.push({ z0: L.z0, z1: L.z1, ext: L.ext });
  }
  return omitBase ? runs.filter(r => r.ext !== base) : runs;
}

export function countChanges(layers) {
  let c = 0;
  for (let i = 1; i < layers.length; i++) if (layers[i].ext !== layers[i - 1].ext) c++;
  return c;
}

// ---------- XML layer_config_ranges ----------

/** Parse le XML existant : Map(objId -> [{min,max,options:[[key,val]]}]) */
export function parseRangesXml(text) {
  const map = new Map();
  if (!text) return map;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  for (const o of doc.querySelectorAll('object')) {
    const id = o.getAttribute('id');
    const ranges = [...o.querySelectorAll('range')].map(r => ({
      min: parseFloat(r.getAttribute('min_z')),
      max: parseFloat(r.getAttribute('max_z')),
      options: [...r.querySelectorAll('option')].map(op => [op.getAttribute('opt_key'), op.textContent]),
    }));
    map.set(id, ranges);
  }
  return map;
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function rangesToXml(map) {
  let s = '<?xml version="1.0" encoding="utf-8"?>\n<objects>\n';
  const ids = [...map.keys()].sort((a, b) => +a - +b);
  for (const id of ids) {
    const ranges = map.get(id);
    if (!ranges || !ranges.length) continue;
    s += ` <object id="${esc(id)}">\n`;
    for (const r of ranges) {
      s += `  <range min_z="${fmt(r.min)}" max_z="${fmt(r.max)}">\n`;
      for (const [k, v] of r.options) s += `   <option opt_key="${esc(k)}">${esc(v)}</option>\n`;
      s += '  </range>\n';
    }
    s += ' </object>\n';
  }
  return s + '</objects>\n';
}

export function runsToRanges(runs, layerHeight) {
  return runs.map(r => ({
    min: r.z0, max: r.z1,
    options: [['extruder', String(r.ext)], ['layer_height', fmt(layerHeight)]],
  }));
}

// ---------- Lecture des infos du 3MF ----------

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1] : null;
};
const parseT = s => (s ? s.trim().split(/\s+/).map(Number) : [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
// 3MF : p' = p · M  (matrice 3x4 en lignes)
const mul = (A, B) => {
  const r = new Array(12);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
    r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j] + (i === 3 ? B[9 + j] : 0);
  }
  return r;
};

function parseObject(models, path, objId, cache) {
  const key = path + '#' + objId;
  if (cache.has(key)) return cache.get(key);
  const text = models.get(path);
  let info = null;
  if (text) {
    const re = new RegExp(`<object\\b[^>]*\\sid="${objId}"[^>]*>([\\s\\S]*?)</object>`);
    const m = text.match(re);
    if (m) {
      const body = m[1];
      const verts = [];
      const vre = /<vertex\b([^>]*?)\/?>/g;
      let v;
      while ((v = vre.exec(body))) verts.push(+attr(v[1], 'x'), +attr(v[1], 'y'), +attr(v[1], 'z'));
      const tris = [];
      const tre = /<triangle\b([^>]*?)\/?>/g;
      let t;
      while ((t = tre.exec(body))) tris.push(+attr(t[1], 'v1'), +attr(t[1], 'v2'), +attr(t[1], 'v3'));
      const comps = [];
      const cre = /<component\b([^>]*?)\/?>/g;
      let c;
      while ((c = cre.exec(body))) {
        comps.push({
          path: (attr(c[1], 'p:path') || '/' + path).replace(/^\//, ''),
          id: attr(c[1], 'objectid'),
          T: parseT(attr(c[1], 'transform')),
        });
      }
      info = { verts, tris, comps };
    }
  }
  cache.set(key, info);
  return info;
}

/**
 * Rassemble le maillage d'un objet (composants compris) en coordonnées plateau.
 * Renvoie {positions: number[], indices: number[], zMin, zMax}.
 */
export function collectMesh(models, path, objId, T, out = { positions: [], indices: [], zMin: Infinity, zMax: -Infinity }, cache = new Map()) {
  const info = parseObject(models, path, objId, cache);
  if (!info) return out;
  const base = out.positions.length / 3;
  const V = info.verts;
  for (let i = 0; i < V.length; i += 3) {
    const x = V[i], y = V[i + 1], z = V[i + 2];
    const X = x * T[0] + y * T[3] + z * T[6] + T[9];
    const Y = x * T[1] + y * T[4] + z * T[7] + T[10];
    const Z = x * T[2] + y * T[5] + z * T[8] + T[11];
    out.positions.push(X, Y, Z);
    if (Z < out.zMin) out.zMin = Z;
    if (Z > out.zMax) out.zMax = Z;
  }
  for (const i of info.tris) out.indices.push(base + i);
  for (const c of info.comps) collectMesh(models, c.path, c.id, mul(c.T, T), out, cache);
  return out;
}

/** Éléments <item> de la section <build> du modèle racine. */
export function parseBuildItems(text) {
  const items = [];
  const re = /<item\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(text))) items.push({ objectid: attr(m[1], 'objectid'), T: parseT(attr(m[1], 'transform')) });
  return items;
}

export function parseProjectSettings(text) {
  try {
    const j = JSON.parse(text);
    const num = v => parseFloat(Array.isArray(v) ? v[0] : v);
    return {
      colors: j.filament_colour || [],
      types: j.filament_type || [],
      layerHeight: num(j.layer_height),
      firstLayer: num(j.initial_layer_print_height),
      printer: j.printer_settings_id || j.printer_model || '',
    };
  } catch {
    return null;
  }
}

/** Objets déclarés dans model_settings.config, dans l'ordre (index 1-based = id de layer_config_ranges). */
export function parseModelSettings(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return [...doc.querySelectorAll('config > object')].map((o, i) => {
    const meta = k => o.querySelector(`:scope > metadata[key="${k}"]`)?.getAttribute('value');
    return { index: i + 1, id: o.getAttribute('id'), name: meta('name') || `Objet ${i + 1}`, extruder: parseInt(meta('extruder') || '1', 10) };
  });
}
