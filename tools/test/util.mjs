// Shared helpers for the headless tests.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Acorn, PALETTE, FB_W, FB_H } from '../../web/js/emu/acorn.js';
import { assemble } from './asm.mjs';
import { makeSsd, makeBasic } from '../../web/js/emu/media.js';

const ROM_DIR = new URL('../../web/roms/', import.meta.url);

export const ROM_FILES = { bbc: ['bbc-os12.rom', 'basic2.rom', 'dfs12.rom'], electron: ['electron-os.rom', 'basic2.rom'] };

const read = (n) => new Uint8Array(fs.readFileSync(new URL(n, ROM_DIR)));

// The Acorn ROMs for a model, or null if they aren't in web/roms (the tests that need them are skipped).
export function roms(model) {
  if (!ROM_FILES[model].every((n) => fs.existsSync(new URL(n, ROM_DIR)))) return null;
  return model === 'bbc' ? { os: read('bbc-os12.rom'), basic: read('basic2.rom'), dfs: read('dfs12.rom') }
    : { os: read('electron-os.rom'), basic: read('basic2.rom') };
}

export function skipNote(what, model) {
  console.log(`  skipped: ${what} (needs ${ROM_FILES[model].join(', ')} in web/roms, see README, "ROMs")`);
}

export function localFile(name) {
  const u = new URL(name, ROM_DIR);
  return fs.existsSync(u) ? new Uint8Array(fs.readFileSync(u)) : null;
}

// A machine with the stub MOS (no ROMs), run to its idle loop.
export function stubMachine(model, opts = {}) {
  const m = new Acorn({ model, ...opts });
  runUntil(m, () => m.readyCount > 0, 20);
  return m;
}

export function runFrames(m, n) {
  for (let i = 0; i < n; i++) m.runFrame();
}

// Run frames until cond() (at most `frames`); true if it came.
export function runUntil(m, cond, frames) {
  for (let i = 0; i < frames; i++) {
    if (cond()) return true;
    m.runFrame();
  }
  return cond();
}

// Run single CPU steps until cond() (at most `cycles`); true if it came.
export function stepUntil(m, cond, cycles) {
  const end = m.cycles + cycles;
  while (m.cycles < end) {
    if (cond()) return true;
    m.cpu.step();
  }
  return cond();
}

// Assemble and put a program in memory; returns { labels, start, end }.
export function load(m, src, defines) {
  const prg = assemble(src, { defines });
  const start = prg[0] | (prg[1] << 8);
  for (let i = 2; i < prg.length; i++) m.poke(start + i - 2, prg[i]);
  return { labels: Object.fromEntries(prg.labels), start, end: start + prg.length - 2, bytes: prg.subarray(2) };
}

export function asmBytes(src, defines) {
  const prg = assemble(src, { defines });
  return { bytes: prg.subarray(2), start: prg[0] | (prg[1] << 8), labels: Object.fromEntries(prg.labels) };
}

// The MODE 7 screen ($7C00, 40 x 25) as text.
export function teletextLines(m) {
  const lines = [];
  for (let r = 0; r < 25; r++) {
    let s = '';
    for (let c = 0; c < 40; c++) {
      const v = m.mem[0x7C00 + r * 40 + c] & 0x7F;
      s += v >= 32 ? String.fromCharCode(v) : ' ';
    }
    lines.push(s.replace(/\s+$/, ''));
  }
  return lines;
}

// BASIC's resident integer variable A% (&0404-&0407).
export function aPercent(m) {
  return (m.mem[0x404] | (m.mem[0x405] << 8) | (m.mem[0x406] << 16) | (m.mem[0x407] << 24)) | 0;
}

// The picture as a PNG.
export function writePng(file, m) {
  const fb = m.fb;
  const rgb = new Uint8Array(FB_W * FB_H * 3);
  for (let i = 0; i < FB_W * FB_H; i++) {
    const c = PALETTE[fb[i] & 7];
    rgb[i * 3] = c[0]; rgb[i * 3 + 1] = c[1]; rgb[i * 3 + 2] = c[2];
  }
  fs.writeFileSync(file, encodePng(FB_W, FB_H, rgb));
}

export function encodePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0;
    for (let x = 0; x < w * 3; x++) raw[o++] = rgb[y * w * 3 + x];
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc(buf) {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}

// --- the BBC's MODEs as MOS 1.20 sets them (the Advanced User Guide's tables) ---

// CRTC R0-R11, the Video ULA's control register, the screen start and the latch's C1 C0.
export const BBC_MODES = {
  0: { crtc: [127, 80, 98, 0x28, 38, 0, 32, 34, 1, 7, 0x67, 8], ula: 0x9C, start: 0x3000, size: 20, bpp: 1, bytesRow: 640 },
  1: { crtc: [127, 80, 98, 0x28, 38, 0, 32, 34, 1, 7, 0x67, 8], ula: 0xD8, start: 0x3000, size: 20, bpp: 2, bytesRow: 640 },
  2: { crtc: [127, 80, 98, 0x28, 38, 0, 32, 34, 1, 7, 0x67, 8], ula: 0xF4, start: 0x3000, size: 20, bpp: 4, bytesRow: 640 },
  3: { crtc: [127, 80, 98, 0x28, 30, 2, 25, 27, 1, 9, 0x67, 9], ula: 0x9C, start: 0x4000, size: 16, bpp: 1, bytesRow: 640 },
  4: { crtc: [63, 40, 49, 0x24, 38, 0, 32, 34, 1, 7, 0x67, 8], ula: 0x88, start: 0x5800, size: 10, bpp: 1, bytesRow: 320 },
  5: { crtc: [63, 40, 49, 0x24, 38, 0, 32, 34, 1, 7, 0x67, 8], ula: 0xC4, start: 0x5800, size: 10, bpp: 2, bytesRow: 320 },
  6: { crtc: [63, 40, 49, 0x24, 30, 2, 25, 27, 1, 9, 0x67, 9], ula: 0x88, start: 0x6000, size: 8, bpp: 1, bytesRow: 320 },
};

// Latch C1 C0 for each screen size in K (the Advanced User Guide, the System VIA's addressable latch).
export const LATCH_SIZE = { 16: [0, 0], 8: [0, 1], 20: [1, 0], 10: [1, 1] };

// Set the latch's C0 (bit 4) and C1 (bit 5) through the System VIA's port B, as the MOS does.
export function setScreenSize(m, k) {
  const [c1, c0] = LATCH_SIZE[k];
  m.poke(0xFE42, 0x0F);
  m.poke(0xFE40, 4 | (c0 << 3));
  m.poke(0xFE40, 5 | (c1 << 3));
}

// Set a BBC MODE's registers from outside (no CPU time).
export function bbcMode(m, n, palette) {
  const md = BBC_MODES[n];
  md.crtc.forEach((v, r) => { m.poke(0xFE00, r); m.poke(0xFE01, v); });
  m.poke(0xFE00, 12); m.poke(0xFE01, md.start >> 11);
  m.poke(0xFE00, 13); m.poke(0xFE01, (md.start >> 3) & 0xFF);
  m.poke(0xFE20, md.ula);
  setScreenSize(m, md.size);
  for (let i = 0; i < 16; i++) m.poke(0xFE21, (i << 4) | (palette[i] ^ 7));
  return md;
}

// The text on a 1-bit-a-pixel screen (MODE 4 / 6 / 0 / 3 layouts), read by
// matching each character cell against the MOS ROM's font at $C000 (for
// tests with the ROMs). start: screen start; cols: 40 or 80; rows; lines a row.
export function bitmapText(m, { start, cols = 40, rows = 25, lines = 10 } = {}) {
  const font = m.os.subarray(0, 0x300);
  const out = [];
  for (let r = 0; r < rows; r++) {
    let s = '';
    for (let c = 0; c < cols; c++) {
      let a = start + r * cols * 8 + c * 8;
      let ch = '?';
      for (let g = 0; g < 96; g++) {
        let same = true, inv = true;
        for (let k = 0; k < 8; k++) {
          const v = m.mem[(a + k) & 0x7FFF];
          if (v !== font[g * 8 + k]) same = false;
          if (v !== (~font[g * 8 + k] & 0xFF)) inv = false;
        }
        if (same || inv) { ch = String.fromCharCode(32 + g); break; }
      }
      s += ch;
    }
    out.push(s.replace(/\s+$/, ''));
  }
  return out;
}

// A disc laid out as Hewco BASIC lays one out (!BOOT: CHAIN "LOADER"; LOADER:
// *RUN PROG), whose PROG at &1900 puts `text` at &0900 (ended by a 0) and
// waits. For the page tests (see cdp.mjs, MARKER).
export function markerDisc(text, model = 'bbc') {
  const prog = asmBytes(`
        * = $1900
        ldx #0
p       lda msg,x
        sta $0900,x
        beq here
        inx
        bne p
here    jmp here
msg     .text "${text}", 0
`);
  const boot = Uint8Array.from(Array.from('CHAIN "LOADER"\r', (c) => c.charCodeAt(0)));
  return makeSsd([
    { name: '!BOOT', load: 0, exec: 0, data: boot },
    { name: 'LOADER', load: model === 'electron' ? 0xFFFF0E00 : 0xFFFF1900, exec: 0xFFFF8023, data: makeBasic(['*RUN PROG']) },
    { name: 'PROG', load: 0x1900, exec: 0x1900, data: prog.bytes },
  ], { title: 'TEST', boot: 3 });
}
