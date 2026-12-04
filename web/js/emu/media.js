// Media files: DFS discs (.ssd single sided, .dsd double sided), UEF tapes
// (gzipped or not) and ZIP files holding them; plus the loaders' file
// formats the machine reads without the Acorn ROMs (a !BOOT, a BASIC
// LOADER of star commands) and makers for discs and tapes (used by the tests).
//
// DFS: 10 sectors of 256 bytes a track, side 0's catalogue in track 0
// sectors 0 and 1: 31 files, names of 7 characters and a directory letter,
// 18-bit load and exec addresses and lengths (Acorn's DFS 1.2 manual, and
// B-em's and the Disc Filing System's own reading of them).
//
// UEF: "UEF File!", a 0, the version, then chunks: a 16-bit id, a 32-bit
// length, the data (the UEF specification, version 0.10). The chunks used:
// 0x0100 data bytes (each sent as 8N1), 0x0104 data in another format,
// 0x0110 carrier tone, 0x0111 carrier tone with a dummy byte, 0x0112 and
// 0x0116 gaps. Lengths in carrier cycles are 2400 Hz cycles, 20 a byte.
//
// The MOS's tape blocks (both machines): $2A, the name (1-10 characters)
// and a 0, the load and exec addresses (4 bytes each), the block number (2),
// the block length (2), a flag byte (bit 7: the last block), 4 spare bytes,
// a CRC of the header, the data and a CRC of the data. CRCs are the MOS's
// CRC-16 (polynomial $1021, starting at 0, sent high byte first).

import { inflateRaw, gunzip, isGzip } from './inflate.js';

function ext(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function ascii(bytes, start, len) {
  return String.fromCharCode(...bytes.subarray(start, start + len));
}

export function isZip(bytes) {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export function isUef(bytes) {
  if (isGzip(bytes)) {
    try { bytes = gunzip(bytes); } catch { return false; }
  }
  return bytes.length >= 12 && ascii(bytes, 0, 9) === 'UEF File!';
}

// Classify a file: 'ssd' | 'dsd' | 'uef' | 'zip' | 'bin' | null.
export function detectType(name, bytes) {
  const e = ext(name);
  if (isZip(bytes)) return 'zip';
  if (e === 'uef' || isUef(bytes)) return 'uef';
  if (e === 'ssd' || e === 'img') return 'ssd';
  if (e === 'dsd') return 'dsd';
  if (e === 'bin' || e === 'rom' || e === 'ram' || e === 'prg' || e === '') return 'bin';
  return null;
}

// --- ZIP -------------------------------------------------------------------------

export function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Invalid ZIP file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014B50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const lNameLen = dv.getUint16(local + 26, true);
    const lExtraLen = dv.getUint16(local + 28, true);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = inflateRaw(raw, usize);
    else continue;
    files.push({ name: name.split('/').pop(), data });
  }
  return files;
}

// Resolve a file (possibly a ZIP) into a list of { name, type, data }.
export function expand(name, bytes) {
  const type = detectType(name, bytes);
  if (type !== 'zip') return type ? [{ name, type, data: bytes }] : [];
  const out = [];
  for (const f of unzip(bytes)) {
    const t = detectType(f.name, f.data);
    if (t && t !== 'zip' && t !== 'bin') out.push({ name: f.name, type: t, data: f.data });
  }
  return out;
}

// --- file names ------------------------------------------------------------------

// A DFS name: "D.NAME" or "NAME" (directory $), compared without case.
export function splitName(name) {
  name = String(name).trim().replace(/^"|"$/g, '');
  const m = /^:\d\.(.*)$/.exec(name);
  if (m) name = m[1];
  if (name.length > 2 && name[1] === '.') return { dir: name[0].toUpperCase(), name: name.slice(2).toUpperCase() };
  return { dir: '$', name: name.toUpperCase() };
}

// --- DFS discs -------------------------------------------------------------------

export class Disc {
  // bytes: an .ssd or .dsd image; sides: 1 or 2 (a .dsd's tracks alternate sides)
  constructor(bytes, sides = 1) {
    this.sides = sides;
    this.tracks = 80;
    const size = this.tracks * sides * 2560;
    this.data = new Uint8Array(Math.max(size, bytes.length));
    this.data.set(bytes);
    this.writeProtect = false;
    this.changed = false;
  }

  static from(name, bytes) {
    return new Disc(bytes, ext(name) === 'dsd' ? 2 : 1);
  }

  offset(side, track, sector) {
    if (side >= this.sides || track >= this.tracks || sector >= 10) return -1;
    return ((track * this.sides + side) * 10 + sector) * 256;
  }

  sector(side, track, sector) {
    const o = this.offset(side, track, sector);
    return o < 0 ? null : this.data.subarray(o, o + 256);
  }

  // The catalogue of a side: { title, boot, sectors, files: [{ dir, name, load, exec, length, start, locked }] }
  catalogue(side = 0) {
    const s0 = this.sector(side, 0, 0), s1 = this.sector(side, 0, 1);
    if (!s0 || !s1) return { title: '', boot: 0, sectors: 0, files: [] };
    const title = (ascii(s0, 0, 8) + ascii(s1, 0, 4)).replace(/[\0 ]+$/, '');
    const count = Math.min(31, s1[5] >> 3);
    const files = [];
    for (let i = 0; i < count; i++) {
      const o = 8 + i * 8;
      const name = ascii(s0, o, 7).replace(/[ \0]+$/, '');
      const dirByte = s0[o + 7];
      const mixed = s1[o + 6];
      const high = (bits) => (bits === 3 ? 0xFF0000 : bits << 16);
      files.push({
        name,
        dir: String.fromCharCode(dirByte & 0x7F),
        locked: (dirByte & 0x80) !== 0,
        load: (s1[o] | (s1[o + 1] << 8) | high((mixed >> 2) & 3)) >>> 0,
        exec: (s1[o + 2] | (s1[o + 3] << 8) | high((mixed >> 6) & 3)) >>> 0,
        length: s1[o + 4] | (s1[o + 5] << 8) | (((mixed >> 4) & 3) << 16),
        start: s1[o + 7] | ((mixed & 3) << 8),
      });
    }
    return { title, boot: (s1[6] >> 4) & 3, sectors: s1[7] | ((s1[6] & 3) << 8), files };
  }

  find(name, side = 0) {
    const want = splitName(name);
    return this.catalogue(side).files.find((f) => f.dir.toUpperCase() === want.dir && f.name.toUpperCase() === want.name) || null;
  }

  // A file's bytes (its sectors in order), or null.
  readFile(name, side = 0) {
    const f = typeof name === 'string' ? this.find(name, side) : name;
    if (!f) return null;
    const out = new Uint8Array(f.length);
    for (let i = 0; i < f.length; i += 256) {
      const lsn = f.start + (i >> 8);
      const s = this.sector(side, Math.floor(lsn / 10), lsn % 10);
      if (!s) break;
      out.set(s.subarray(0, Math.min(256, f.length - i)), i);
    }
    return { ...f, data: out };
  }
}

// --- UEF tapes -------------------------------------------------------------------

// The chunks of a UEF: [{ id, data }].
export function parseUef(bytes) {
  if (isGzip(bytes)) bytes = gunzip(bytes);
  if (ascii(bytes, 0, 9) !== 'UEF File!') throw new Error('not a UEF file');
  const chunks = [];
  let p = 12;
  while (p + 6 <= bytes.length) {
    const id = bytes[p] | (bytes[p + 1] << 8);
    const len = (bytes[p + 2] | (bytes[p + 3] << 8) | (bytes[p + 4] << 16) | (bytes[p + 5] << 24)) >>> 0;
    p += 6;
    chunks.push({ id, data: bytes.subarray(p, Math.min(bytes.length, p + len)) });
    p += len;
  }
  return chunks;
}

function f32(d, o) {
  return new DataView(d.buffer, d.byteOffset + o, 4).getFloat32(0, true);
}

// The tape as the cassette interface hears it: [{ t: 'tone' | 'gap', n }, { t: 'byte', v }]
// with n in byte times (20 carrier cycles, 8.33 ms at 1200 baud).
export function tapeEvents(chunks) {
  const ev = [];
  const byteTimes = (cycles) => Math.max(1, Math.round(cycles / 20));
  for (const { id, data: d } of chunks) {
    switch (id) {
      case 0x0100:
        for (const v of d) ev.push({ t: 'byte', v });
        break;
      case 0x0104: {
        const bits = d[0];
        for (let i = 3; i < d.length; i++) ev.push({ t: 'byte', v: bits === 7 ? d[i] & 0x7F : d[i] });
        break;
      }
      case 0x0110:
        ev.push({ t: 'tone', n: byteTimes(d[0] | (d[1] << 8)) });
        break;
      case 0x0111:
        ev.push({ t: 'tone', n: byteTimes(d[0] | (d[1] << 8)) });
        ev.push({ t: 'byte', v: 0xAA });
        ev.push({ t: 'tone', n: byteTimes(d[2] | (d[3] << 8)) });
        break;
      case 0x0112:
        ev.push({ t: 'gap', n: byteTimes(d[0] | (d[1] << 8)) });
        break;
      case 0x0116:
        ev.push({ t: 'gap', n: Math.max(1, Math.round(f32(d, 0) * 120)) });
        break;
      default:
        break;
    }
  }
  return ev;
}

export function crc16(bytes, start = 0, end = bytes.length) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc;
}

// The files on a tape, read from its MOS blocks: [{ name, load, exec, data, blocks, crcErrors }].
export function tapeFiles(chunks) {
  const bytes = [];
  for (const e of tapeEvents(chunks)) if (e.t === 'byte') bytes.push(e.v);
  const files = [];
  let cur = null;
  let p = 0;
  while (p < bytes.length) {
    if (bytes[p] !== 0x2A) { p++; continue; }
    const h = p + 1;
    let q = h;
    while (q < bytes.length && bytes[q] !== 0 && q - h < 10) q++;
    if (q >= bytes.length || bytes[q] !== 0) { p++; continue; }
    const name = String.fromCharCode(...bytes.slice(h, q));
    const r = q + 1;
    if (r + 19 > bytes.length) break;
    const u32 = (o) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
    const load = u32(r), exec = u32(r + 4);
    const block = bytes[r + 8] | (bytes[r + 9] << 8);
    const len = bytes[r + 10] | (bytes[r + 11] << 8);
    const flag = bytes[r + 12];
    const hcrc = (bytes[r + 17] << 8) | bytes[r + 18];
    const hdr = Uint8Array.from(bytes.slice(h, r + 17));
    if (crc16(hdr) !== hcrc) { p++; continue; }
    const d = r + 19;
    const data = Uint8Array.from(bytes.slice(d, d + len));
    let crcError = false;
    if (len) {
      const dcrc = (bytes[d + len] << 8) | bytes[d + len + 1];
      crcError = crc16(data) !== dcrc;
    }
    if (block === 0 || !cur || cur.name !== name) {
      cur = { name, load, exec, parts: [], blocks: 0, crcErrors: 0 };
      files.push(cur);
    }
    cur.parts.push(data);
    cur.blocks++;
    if (crcError) cur.crcErrors++;
    p = d + len + (len ? 2 : 0);
    if (flag & 0x80) cur = null;
  }
  return files.map((f) => {
    const total = f.parts.reduce((n, x) => n + x.length, 0);
    const data = new Uint8Array(total);
    let o = 0;
    for (const x of f.parts) { data.set(x, o); o += x.length; }
    return { name: f.name, load: f.load, exec: f.exec, data, blocks: f.blocks, crcErrors: f.crcErrors };
  });
}

// --- loaders ---------------------------------------------------------------------

// The star commands of a BASIC program whose lines are star commands (a
// LOADER): lines are $0D, the line number (high, low), the line's length and
// its text; the program ends $0D $FF. BASIC keeps a * line as plain text.
// Other lines are returned as they are, for the caller to skip.
export function basicLines(bytes) {
  const lines = [];
  let p = 0;
  while (p + 3 < bytes.length && bytes[p] === 0x0D && bytes[p + 1] !== 0xFF) {
    const num = (bytes[p + 1] << 8) | bytes[p + 2];
    const len = bytes[p + 3];
    if (len < 4) break;
    const text = String.fromCharCode(...bytes.subarray(p + 4, p + len));
    lines.push({ num, text });
    p += len;
  }
  return lines;
}

export function starCommands(bytes) {
  return basicLines(bytes).map((l) => l.text.trim()).filter((t) => t.startsWith('*')).map((t) => t.replace(/^\*+\s*/, ''));
}

// A !BOOT file's lines (text, ended by CR).
export function textLines(bytes) {
  return String.fromCharCode(...bytes).split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
}

// A command's file name if it runs a file: "RUN name", "/name", "name" (a *
// command that isn't built in runs the file of that name); null for others.
const BUILT_IN = new Set(['OPT', 'FX', 'TAPE', 'DISC', 'DISK', 'BASIC', 'KEY', 'TV', 'MOTOR', 'CAT', '.', 'EXEC', 'SPOOL',
  'LOAD', 'SAVE', 'DRIVE', 'DIR', 'LIB', 'INFO', 'ACCESS', 'DELETE', 'RENAME', 'TITLE', 'WIPE', 'BUILD', 'COMPACT', 'BACKUP',
  'COPY', 'DESTROY', 'ENABLE', 'FORM', 'VERIFY', 'FREE', 'MAP', 'HELP', 'ROM', 'CODE', 'LINE', 'SHADOW', 'TYPE', 'LIST', 'DUMP']);

export function runTarget(cmd) {
  cmd = cmd.trim().replace(/^\*+\s*/, '');
  let m = /^(?:RUN|R\.)\s*("?)([^"\s]+)\1/i.exec(cmd);
  if (m) return m[2];
  m = /^\/\s*("?)([^"\s]+)\1/.exec(cmd);
  if (m) return m[2];
  m = /^("?)([!-~]+?)\1(?:\s|$)/.exec(cmd);
  if (m && !BUILT_IN.has(m[2].toUpperCase().replace(/\.$/, ''))) return m[2];
  return null;
}

// The file a CHAIN "name" line chains, or null.
export function chainTarget(line) {
  const m = /^(?:CHAIN|CH\.)\s*"([^"]+)"/i.exec(line.trim());
  return m ? m[1] : null;
}

// --- makers (tests, and anyone who wants a disc or tape) --------------------------

// An .ssd from files [{ name: 'D.NAME' or 'NAME', load, exec, data }] with a !BOOT option.
export function makeSsd(files, { title = '', boot = 0, tracks = 80 } = {}) {
  const img = new Uint8Array(tracks * 2560);
  const s0 = img.subarray(0, 256), s1 = img.subarray(256, 512);
  for (let i = 0; i < 12; i++) {
    const c = i < title.length ? title.charCodeAt(i) : 0;
    if (i < 8) s0[i] = c; else s1[i - 8] = c;
  }
  let next = 2;
  const placed = files.map((f) => {
    const start = next;
    next += Math.ceil(f.data.length / 256);
    return { ...f, start };
  });
  if (next > tracks * 10) throw new Error('disc full');
  // the catalogue lists files from the highest start sector down
  const order = placed.slice().sort((a, b) => b.start - a.start);
  order.forEach((f, i) => {
    const n = splitName(f.name);
    const o = 8 + i * 8;
    for (let k = 0; k < 7; k++) s0[o + k] = k < n.name.length ? n.name.charCodeAt(k) : 0x20;
    s0[o + 7] = n.dir.charCodeAt(0);
    const load = f.load >>> 0, exec = f.exec >>> 0, len = f.data.length;
    const hb = (a) => (a >= 0xFF0000 ? 3 : (a >> 16) & 3);
    s1[o] = load & 0xFF; s1[o + 1] = (load >> 8) & 0xFF;
    s1[o + 2] = exec & 0xFF; s1[o + 3] = (exec >> 8) & 0xFF;
    s1[o + 4] = len & 0xFF; s1[o + 5] = (len >> 8) & 0xFF;
    s1[o + 6] = (hb(exec) << 6) | (((len >> 16) & 3) << 4) | (hb(load) << 2) | ((f.start >> 8) & 3);
    s1[o + 7] = f.start & 0xFF;
    img.set(f.data, f.start * 256);
  });
  s1[5] = files.length * 8;
  const sectors = tracks * 10;
  s1[6] = ((boot & 3) << 4) | ((sectors >> 8) & 3);
  s1[7] = sectors & 0xFF;
  return img;
}

// A UEF from files [{ name, load, exec, data }] as the MOS saves them: 256-byte
// blocks, a carrier tone before each file and between blocks.
export function makeUef(files) {
  const out = [];
  const chunk = (id, data) => {
    out.push(id & 0xFF, id >> 8, data.length & 0xFF, (data.length >> 8) & 0xFF, (data.length >> 16) & 0xFF, 0);
    for (const b of data) out.push(b);
  };
  const header = Array.from('UEF File!', (c) => c.charCodeAt(0));
  out.push(...header, 0, 10, 0);
  for (const f of files) {
    const n = Math.max(1, Math.ceil(f.data.length / 256));
    chunk(0x0110, [0xA0, 0x0F]);    // 4000 cycles: 1.67 s
    for (let b = 0; b < n; b++) {
      const part = f.data.subarray(b * 256, Math.min(f.data.length, (b + 1) * 256));
      const h = [];
      for (const c of f.name.slice(0, 10)) h.push(c.charCodeAt(0));
      h.push(0);
      const u32 = (v) => { h.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF); };
      u32(f.load >>> 0); u32(f.exec >>> 0);
      h.push(b & 0xFF, b >> 8, part.length & 0xFF, part.length >> 8, b === n - 1 ? 0x80 : 0);
      u32(0);
      const hc = crc16(Uint8Array.from(h));
      const block = [0x2A, ...h, hc >> 8, hc & 0xFF];
      if (part.length) {
        const dc = crc16(part);
        block.push(...part, dc >> 8, dc & 0xFF);
      }
      chunk(0x0100, block);
      chunk(0x0110, b === n - 1 ? [0xF4, 0x01] : [0x58, 0x02]);
    }
    chunk(0x0112, [0xB0, 0x04]);
  }
  return Uint8Array.from(out);
}

// A BASIC program of lines of text (no keywords tokenised): star commands only.
export function makeBasic(lines) {
  const out = [];
  lines.forEach((text, i) => {
    const num = (i + 1) * 10;
    out.push(0x0D, num >> 8, num & 0xFF, text.length + 4, ...Array.from(text, (c) => c.charCodeAt(0)));
  });
  out.push(0x0D, 0xFF);
  return Uint8Array.from(out);
}
