// Lecture / écriture minimale de ZIP (3MF) sans dépendance.
// Les entrées non modifiées sont recopiées telles quelles (octets compressés d'origine).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

async function pipe(u8, transform) {
  const s = new Blob([u8]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(s).arrayBuffer());
}

function readZip64Extra(dv, start, len, need) {
  // need: {usize, csize, offset} booleans, dans cet ordre
  let p = start;
  const end = start + len;
  while (p + 4 <= end) {
    const id = dv.getUint16(p, true), sz = dv.getUint16(p + 2, true);
    if (id === 0x0001) {
      let q = p + 4;
      const out = {};
      for (const k of ['usize', 'csize', 'offset']) {
        if (need[k]) { out[k] = Number(dv.getBigUint64(q, true)); q += 8; }
      }
      return out;
    }
    p += 4 + sz;
  }
  return {};
}

export async function readZip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Ce n'est pas un fichier ZIP / 3MF valide.");
  let count = dv.getUint16(eocd + 10, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if (cdOff === 0xFFFFFFFF || count === 0xFFFF) {
    const loc = eocd - 20;
    if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
      const e64 = Number(dv.getBigUint64(loc + 8, true));
      count = Number(dv.getBigUint64(e64 + 32, true));
      cdOff = Number(dv.getBigUint64(e64 + 48, true));
    }
  }
  const dec = new TextDecoder();
  const entries = [];
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Répertoire central ZIP corrompu.');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const time = dv.getUint16(p + 12, true);
    const date = dv.getUint16(p + 14, true);
    const crc = dv.getUint32(p + 16, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true);
    const el = dv.getUint16(p + 30, true);
    const cl = dv.getUint16(p + 32, true);
    let off = dv.getUint32(p + 42, true);
    const nameBytes = u8.slice(p + 46, p + 46 + nl);
    if (usize === 0xFFFFFFFF || csize === 0xFFFFFFFF || off === 0xFFFFFFFF) {
      const z = readZip64Extra(dv, p + 46 + nl, el, {
        usize: usize === 0xFFFFFFFF, csize: csize === 0xFFFFFFFF, offset: off === 0xFFFFFFFF,
      });
      if (z.usize !== undefined) usize = z.usize;
      if (z.csize !== undefined) csize = z.csize;
      if (z.offset !== undefined) off = z.offset;
    }
    p += 46 + nl + el + cl;
    const lnl = dv.getUint16(off + 26, true), lel = dv.getUint16(off + 28, true);
    const start = off + 30 + lnl + lel;
    entries.push({
      name: dec.decode(nameBytes), nameBytes, flags, method, time, date, crc, csize, usize,
      raw: u8.subarray(start, start + csize),
      data: null, modified: false,
    });
  }
  return entries;
}

export async function entryData(e) {
  if (e.data) return e.data;
  if (e.method === 0) e.data = e.raw.slice();
  else if (e.method === 8) e.data = await pipe(e.raw, new DecompressionStream('deflate-raw'));
  else throw new Error(`Méthode de compression ${e.method} non gérée (${e.name}).`);
  return e.data;
}

export async function entryText(e) {
  return new TextDecoder().decode(await entryData(e));
}

/** Remplace (ou ajoute) le contenu d'une entrée. */
export function setEntry(entries, name, data) {
  if (typeof data === 'string') data = new TextEncoder().encode(data);
  let e = entries.find(x => x.name === name);
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  if (!e) {
    e = { name, nameBytes: new TextEncoder().encode(name), flags: 0x0800, time, date };
    entries.push(e);
  }
  Object.assign(e, { data, modified: true, time, date });
}

export async function writeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    let method, crc, csize, usize, body;
    if (e.modified) {
      usize = e.data.length;
      crc = crc32(e.data);
      body = await pipe(e.data, new CompressionStream('deflate-raw'));
      method = 8;
      csize = body.length;
    } else {
      ({ method, crc, csize, usize } = e);
      body = e.raw;
    }
    const flags = 0x0800; // UTF-8, pas de data descriptor
    const nb = e.nameBytes;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, flags, true);
    lh.setUint16(8, method, true);
    lh.setUint16(10, e.time, true);
    lh.setUint16(12, e.date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, csize, true);
    lh.setUint32(22, usize, true);
    lh.setUint16(26, nb.length, true);
    lh.setUint16(28, 0, true);
    parts.push(lh.buffer, nb, body);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, flags, true);
    ch.setUint16(10, method, true);
    ch.setUint16(12, e.time, true);
    ch.setUint16(14, e.date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, csize, true);
    ch.setUint32(24, usize, true);
    ch.setUint16(28, nb.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nb);
    offset += 30 + nb.length + body.length;
  }
  let cdSize = 0;
  for (const c of central) cdSize += c.byteLength;
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  return new Blob([...parts, ...central, eocd.buffer], { type: 'model/3mf' });
}
