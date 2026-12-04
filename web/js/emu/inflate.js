// A small DEFLATE decoder (RFC 1951) with the gzip wrapper (RFC 1952), so
// gzipped UEF tapes and ZIP files open at once, in the browser and in Node
// alike, without waiting on a stream.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
  4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// A Huffman table from code lengths: counts per length and symbols in code order.
function table(lengths) {
  const counts = new Uint16Array(16);
  for (const l of lengths) counts[l]++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
  const symbols = new Uint16Array(lengths.length);
  lengths.forEach((l, s) => { if (l) symbols[offs[l]++] = s; });
  return { counts, symbols };
}

let FIXED_LIT = null, FIXED_DIST = null;
function fixedTables() {
  if (!FIXED_LIT) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288);
    FIXED_LIT = table(l);
    FIXED_DIST = table(new Uint8Array(30).fill(5));
  }
}

// Inflate raw DEFLATE data. `sizeHint` sizes the first output buffer.
export function inflateRaw(src, sizeHint = 0) {
  let pos = 0, bit = 0, bits = 0;
  let out = new Uint8Array(Math.max(sizeHint, src.length * 4, 1024));
  let len = 0;

  const need = (n) => {
    while (bits < n) {
      if (pos >= src.length) throw new Error('inflate: data ends early');
      bit |= src[pos++] << bits;
      bits += 8;
    }
  };
  const get = (n) => {
    if (!n) return 0;
    need(n);
    const v = bit & ((1 << n) - 1);
    bit >>>= n;
    bits -= n;
    return v;
  };
  const decode = (t) => {
    let code = 0, first = 0, index = 0;
    for (let l = 1; l < 16; l++) {
      code |= get(1);
      const count = t.counts[l];
      if (code - first < count) return t.symbols[index + code - first];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('inflate: bad code');
  };
  const room = (n) => {
    if (len + n <= out.length) return;
    let size = out.length * 2;
    while (size < len + n) size *= 2;
    const bigger = new Uint8Array(size);
    bigger.set(out.subarray(0, len));
    out = bigger;
  };

  let last = 0;
  while (!last) {
    last = get(1);
    const type = get(2);
    if (type === 0) {
      bit = 0; bits = 0;
      if (pos + 4 > src.length) throw new Error('inflate: data ends early');
      const n = src[pos] | (src[pos + 1] << 8);
      pos += 4;
      room(n);
      out.set(src.subarray(pos, pos + n), len);
      len += n;
      pos += n;
      continue;
    }
    let lit, dist;
    if (type === 1) {
      fixedTables();
      lit = FIXED_LIT; dist = FIXED_DIST;
    } else if (type === 2) {
      const hlit = get(5) + 257, hdist = get(5) + 1, hclen = get(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = get(3);
      const clt = table(cl);
      const lengths = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist;) {
        const s = decode(clt);
        if (s < 16) lengths[i++] = s;
        else {
          let rep = 0, v = 0;
          if (s === 16) { v = lengths[i - 1]; rep = 3 + get(2); }
          else if (s === 17) rep = 3 + get(3);
          else rep = 11 + get(7);
          while (rep--) lengths[i++] = v;
        }
      }
      lit = table(lengths.subarray(0, hlit));
      dist = table(lengths.subarray(hlit));
    } else {
      throw new Error('inflate: bad block type');
    }
    for (;;) {
      const s = decode(lit);
      if (s < 256) { room(1); out[len++] = s; continue; }
      if (s === 256) break;
      const n = LEN_BASE[s - 257] + get(LEN_EXTRA[s - 257]);
      const ds = decode(dist);
      const d = DIST_BASE[ds] + get(DIST_EXTRA[ds]);
      if (d > len) throw new Error('inflate: bad distance');
      room(n);
      for (let i = 0; i < n; i++, len++) out[len] = out[len - d];
    }
  }
  return out.slice(0, len);
}

export function isGzip(bytes) {
  return bytes.length > 18 && bytes[0] === 0x1F && bytes[1] === 0x8B && bytes[2] === 8;
}

// The data inside a gzip file.
export function gunzip(bytes) {
  if (!isGzip(bytes)) throw new Error('not a gzip file');
  const flags = bytes[3];
  let p = 10;
  if (flags & 4) p += 2 + (bytes[p] | (bytes[p + 1] << 8));
  if (flags & 8) { while (bytes[p]) p++; p++; }
  if (flags & 16) { while (bytes[p]) p++; p++; }
  if (flags & 2) p += 2;
  const n = bytes.length;
  const size = (bytes[n - 4] | (bytes[n - 3] << 8) | (bytes[n - 2] << 16) | (bytes[n - 1] << 24)) >>> 0;
  return inflateRaw(bytes.subarray(p, n - 8), size);
}
