// The picture, pixel by pixel, against the screen layouts in Acorn's
// Advanced User Guides (BBC Micro, Electron): every BBC MODE 0-6 and every
// Electron MODE 0-6 with random screen memory and a palette of distinct
// colours; the BBC's screen wrap for each of the latch's four sizes; a
// 32-column screen; and a palette change in the middle of the frame landing
// on the line the timing says.
//
// Where the MOS's MODEs are: the picture's first pixel 80 frame buffer pixels
// in (10 us after the horizontal sync starts, the PAL picture's left edge, and
// 80 = (128 - R2 98) x 8 - 160 in MODE 0) and its first line 17 down (23 lines
// after the vertical sync starts, which is R7 34 x 8 = line 272 of 312).
import assert from 'node:assert/strict';
import { stubMachine, runFrames, bbcMode, BBC_MODES, setScreenSize, load, stepUntil, writePng } from './util.mjs';
import { FB_W } from '../../web/js/emu/acorn.js';

const X0 = 80, Y0 = 17;
let checks = 0;

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s >>> 24; };
}

// The logical colour of pixel px of a screen line, from the Advanced User Guide's byte layouts.
function pixelOf(b, bpp, k) {
  if (bpp === 1) return (b >> (7 - k)) & 1;
  if (bpp === 2) return (((b >> (7 - k)) & 1) << 1) | ((b >> (3 - k)) & 1);
  return (((b >> (7 - k)) & 1) << 3) | (((b >> (5 - k)) & 1) << 2) | (((b >> (3 - k)) & 1) << 1) | ((b >> (1 - k)) & 1);
}

// The colour a logical colour shows (test palettes: all different where they can be).
const LOGICAL = { 1: [4, 3], 2: [2, 1, 6, 7], 4: [0, 1, 2, 3, 4, 5, 6, 7, 7, 6, 5, 4, 3, 2, 1, 0] };

// The BBC's 16 palette entries for a MODE: an entry's index is the shift
// register's bits 7, 5, 3 and 1, so in 2-colour MODEs it is bit 3 that
// counts, in 4-colour MODEs bits 3 and 1 (as the MOS programs them).
function bbcPalette(bpp) {
  const p = [];
  for (let i = 0; i < 16; i++) {
    const logical = bpp === 1 ? (i >> 3) & 1 : bpp === 2 ? (((i >> 3) & 1) << 1) | ((i >> 1) & 1) : i;
    p.push(LOGICAL[bpp][logical]);
  }
  return p;
}

function checkScreen(m, { start, bytesRow, bpp, rows, lines, pxAcross, wrap, y0 = Y0 }, label) {
  const ppb = 8 / bpp, pw = 640 / pxAcross;
  const colours = LOGICAL[bpp];
  let bad = 0, first = '';
  for (let line = -4; line < rows * lines + 4; line++) {
    for (let px = -8; px < pxAcross + 8; px++) {
      const x0 = X0 + px * pw, y = y0 + line;
      let want = 0;
      const row = Math.floor(line / lines), ra = line - row * lines;
      if (line >= 0 && px >= 0 && px < pxAcross && line < rows * lines && ra < 8) {
        let addr = start + row * bytesRow + Math.floor(px / ppb) * 8 + ra;
        if (addr >= 0x8000) addr = (addr - wrap) & 0x7FFF;   // the adder takes the size off once, in 15 bits
        want = colours[pixelOf(m.mem[addr], bpp, px % ppb)];
      }
      for (let k = 0; k < pw; k++) {
        const got = m.fb[y * FB_W + x0 + k];
        if (got !== want) { if (!bad++) first = `(${px},${line}) got ${got} want ${want}`; }
        checks++;
      }
    }
  }
  assert.equal(bad, 0, `${label}: ${bad} pixels wrong, first ${first}`);
}

// --- BBC MODEs 0-6 ---
{
  const m = stubMachine('bbc');
  const r = rng(1);
  for (let a = 0x3000; a < 0x8000; a++) m.poke(a, r());
  for (const n of [0, 1, 2, 3, 4, 5, 6]) {
    const md = bbcMode(m, n, bbcPalette(BBC_MODES[n].bpp));
    runFrames(m, 3);
    const lines = n === 3 || n === 6 ? 10 : 8;
    // the picture's first line is 23 lines after the vertical sync starts:
    // 312 - R7 x lines a row - 23 (17 in MODEs 0-2 and 4-5, 19 in MODEs 3 and 6)
    const y0 = 312 - md.crtc[7] * lines - 23;
    checkScreen(m, { start: md.start, bytesRow: md.bytesRow, bpp: md.bpp, rows: lines === 10 ? 25 : 32, lines,
      pxAcross: md.bytesRow / 8 * (8 / md.bpp), wrap: md.size * 1024, y0 }, `BBC MODE ${n}`);
    assert.deepEqual(m.display, { x: X0, y: y0, w: 640, h: lines === 10 ? 250 : 256 }, `BBC MODE ${n} picture rectangle`);
    if (process.env.PNG) writePng(`bbc-mode${n}.png`, m);
  }
  console.log('BBC MODEs 0-6: ok');
}

// --- BBC wrap: the screen starts 2 rows (640 bytes) before $8000 in MODE 4's
// layout, and the third row comes from $8000 less the latch's size ---
{
  const m = stubMachine('bbc');
  const r = rng(2);
  for (let a = 0x3000; a < 0x8000; a++) m.poke(a, r());
  for (const k of [16, 8, 20, 10]) {
    bbcMode(m, 4, bbcPalette(1));
    setScreenSize(m, k);
    const start = 0x8000 - 640;
    m.poke(0xFE00, 12); m.poke(0xFE01, start >> 11);
    m.poke(0xFE00, 13); m.poke(0xFE01, (start >> 3) & 0xFF);
    runFrames(m, 3);
    checkScreen(m, { start, bytesRow: 320, bpp: 1, rows: 32, lines: 8, pxAcross: 320, wrap: k * 1024 }, `BBC wrap ${k}K`);
  }
  console.log('BBC screen wrap, 16K 8K 20K 10K: ok');
}

// --- a 32-column MODE 4 screen (R1 32, R2 45 to keep it in the middle; 256 bytes a row) ---
{
  const m = stubMachine('bbc');
  const r = rng(3);
  for (let a = 0x5800; a < 0x8000; a++) m.poke(a, r());
  bbcMode(m, 4, bbcPalette(1));
  m.poke(0xFE00, 1); m.poke(0xFE01, 32);
  m.poke(0xFE00, 2); m.poke(0xFE01, 45);
  m.poke(0xFE00, 6); m.poke(0xFE01, 32);
  const start = 0x6000;
  m.poke(0xFE00, 12); m.poke(0xFE01, start >> 11);
  m.poke(0xFE00, 13); m.poke(0xFE01, (start >> 3) & 0xFF);
  setScreenSize(m, 8);
  runFrames(m, 3);
  // 4 characters (64 pixels) each side are border; 32 x 8 x 2 = 512 pixels of picture
  const fb = m.fb;
  let bad = 0;
  for (let line = 0; line < 256; line++) {
    for (let px = 0; px < 256; px++) {
      const addr = start + (line >> 3) * 256 + (px >> 3) * 8 + (line & 7);
      const want = LOGICAL[1][(m.mem[addr] >> (7 - (px & 7))) & 1];
      const x = X0 + 64 + px * 2;
      if (fb[(Y0 + line) * FB_W + x] !== want || fb[(Y0 + line) * FB_W + x + 1] !== want) bad++;
      checks++;
    }
    for (let x = X0 - 16; x < X0 + 64; x++) { if (fb[(Y0 + line) * FB_W + x]) bad++; checks++; }
    for (let x = X0 + 576; x < X0 + 656; x++) { if (fb[(Y0 + line) * FB_W + x]) bad++; checks++; }
  }
  assert.equal(bad, 0, `32-column screen: ${bad} pixels wrong`);
  assert.deepEqual(m.display, { x: X0 + 64, y: Y0, w: 512, h: 256 });
  console.log('BBC 32-column screen: ok');
}

// --- a palette change in the middle of the frame. The program waits for the
// vertical sync (the System VIA's CA1 flag, polled with interrupts off), then
// starts the User VIA's timer 1 (one shot) for 140 lines' time less the
// program's own cycles, and when it runs out sets logical colour 0 to red.
// The sync starts at line 272; 140 lines on is line 100 of the next frame's
// picture: the change must show from line 100 (frame buffer line 117), from
// the character the write lands in. ---
{
  const m = stubMachine('bbc');
  for (let a = 0x5800; a < 0x8000; a++) m.poke(a, 0);
  bbcMode(m, 4, bbcPalette(1));
  const T = 140 * 64 - 2;     // microseconds; the timer runs N + 1.5 us, the write comes a few us later
  const p = load(m, `
        * = $2000
        sei
        lda #$7F
        sta $FE4E           ; System VIA interrupts off
        sta $FE6E
        lda #$00
        sta $FE6B           ; User VIA timer 1 one shot
        lda #$02
        sta $FE4D
wait    lda $FE4D           ; vertical sync (CA1)
        and #$02
        beq wait
        lda #<${T}
        sta $FE64
        lda #>${T}
        sta $FE65           ; starts timer 1
t1      bit $FE6D
        bvc t1
        ldx #$0F
        lda #$06            ; logical colours 0-7 (2-colour: logical 0): red (1 EOR 7)
pal     sta $FE21
        clc
        adc #$10
        dex
        cpx #$07
        bne pal
done    jmp done
`);
  m.cpu.pc = p.start;
  assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.done, 200000), 'the program ran');
  m.runFrame();           // the rest of the frame the change was made in
  // The first red pixel 0 of a character (its colour from palette entry 0, written first):
  // about 140.25 lines after the sync starts, so line 100, about 16 characters (us) in.
  const fb = m.fb;
  let first = null;
  for (let l = 0; l < 256 && !first; l++) {
    for (let c = 0; c < 40; c++) if (fb[(Y0 + l) * FB_W + X0 + c * 16] === 1) { first = { line: l, char: c }; break; }
  }
  assert.ok(first && first.line === 100 && first.char >= 8 && first.char <= 24, `palette change from ${JSON.stringify(first)}, expected line 100`);
  assert.equal(fb[(Y0 + 99) * FB_W + X0 + 39 * 16], 4, 'line 99 unchanged');
  assert.equal(fb[(Y0 + 101) * FB_W + X0], 1, 'line 101 red');
  console.log(`BBC mid-frame palette change: line ${first.line}, character ${first.char}: ok`);
}

// --- Electron MODEs 0-6 ---

// The Electron's palette registers (the Electron Advanced User Guide): pairs
// $FE08/9, $FE0A/B, $FE0C/D, $FE0E/F each set four logical colours, a 0 bit
// turning a colour component on.
const ELK_GROUPS = [[0, 2, 8, 10], [4, 6, 12, 14], [5, 7, 13, 15], [1, 3, 9, 11]];
function elkPalette(m, byIndex) {
  for (let g = 0; g < 4; g++) {
    const [a, b, c, d] = ELK_GROUPS[g].map((i) => byIndex[i]);
    const B = (v) => (v >> 2) & 1, G = (v) => (v >> 1) & 1, R = (v) => v & 1;
    const even = ~((B(a) << 4) | (B(b) << 5) | (B(c) << 6) | (B(d) << 7) | (G(c) << 2) | (G(d) << 3)) & 0xFF;
    const odd = ~((R(a) << 0) | (R(b) << 1) | (R(c) << 2) | (R(d) << 3) | (G(a) << 4) | (G(b) << 5)) & 0xFF;
    m.poke(0xFE08 + g * 2, even);
    m.poke(0xFE09 + g * 2, odd);
  }
}

const ELK = [
  { start: 0x3000, bytesRow: 640, bpp: 1, lines: 8 }, { start: 0x3000, bytesRow: 640, bpp: 2, lines: 8 },
  { start: 0x3000, bytesRow: 640, bpp: 4, lines: 8 }, { start: 0x4000, bytesRow: 640, bpp: 1, lines: 10 },
  { start: 0x5800, bytesRow: 320, bpp: 1, lines: 8 }, { start: 0x5800, bytesRow: 320, bpp: 2, lines: 8 },
  { start: 0x6000, bytesRow: 320, bpp: 1, lines: 10 },
];
const ELK_SIZE = [0x5000, 0x5000, 0x5000, 0x4000, 0x2800, 0x2800, 0x2000];
{
  const m = stubMachine('electron');
  const r = rng(4);
  for (let a = 0x3000; a < 0x8000; a++) m.poke(a, r());
  for (let n = 0; n < 7; n++) {
    const md = ELK[n];
    m.poke(0xFE07, n << 3);
    m.poke(0xFE02, (md.start >> 1) & 0xE0);
    m.poke(0xFE03, (md.start >> 9) & 0x3F);
    // the palette index of a logical colour: 2 colours 0 and 8; 4 colours 0, 2, 8, 10; 16 colours itself
    const byIndex = new Array(16).fill(0);
    if (md.bpp === 4) for (let i = 0; i < 16; i++) byIndex[i] = LOGICAL[4][i];
    else if (md.bpp === 2) [0, 2, 8, 10].forEach((idx, l) => { byIndex[idx] = LOGICAL[2][l]; });
    else [0, 8].forEach((idx, l) => { byIndex[idx] = LOGICAL[1][l]; });
    elkPalette(m, byIndex);
    runFrames(m, 3);
    checkScreen(m, { start: md.start, bytesRow: md.bytesRow, bpp: md.bpp, rows: md.lines === 10 ? 25 : 32, lines: md.lines,
      pxAcross: md.bytesRow / 8 * (8 / md.bpp), wrap: ELK_SIZE[n] }, `Electron MODE ${n}`);
    if (process.env.PNG) writePng(`elk-mode${n}.png`, m);
  }
  console.log('Electron MODEs 0-6: ok');
}

// --- BBC MODE 7: the teletext character generator ---
// The CRTC and Video ULA set up as MOS 1.20 sets MODE 7 (R7 28, interlace sync and
// video, 10 lines a row; the screen at $7C00), a made-up font in place of the
// MOS's, and rows of teletext codes, against the SAA5050's rules: control
// codes show as spaces (or the held mosaic), colours and mosaics take effect
// after their code, new background and hold at it, separated mosaics lose
// a column and a line of each cell, double height shows a row's top half and
// the next row's bottom half, concealed text is hidden.
{
  const m = stubMachine('bbc');
  const font = new Uint8Array(0x300);
  for (let i = 8; i < font.length; i++) font[i] = (i * 37 + 11) & 0xFF;   // the space blank, as in the MOS's
  m.video.font = font;
  [63, 40, 51, 36, 30, 2, 25, 28, 0x93, 18, 0x20, 19, 0x28, 0].forEach((v, r) => { m.poke(0xFE00, r); m.poke(0xFE01, v); });
  m.poke(0xFE20, 0x4B);
  for (let a = 0x7C00; a < 0x8000; a++) m.poke(a, 0x20);
  const rows = [
    [0x81, 0x41, 0x42],                 // red letters
    [0x97, 0x7F, 0x35],                 // white mosaics: all six, then 1 + 4 + 16 + 32
    [0x9A, 0x97, 0x7F],                 // separated
    [0x84, 0x9D, 0x81, 0x41],           // blue background, then red letters on it
    [0x8D, 0x41],                       // double height: the top half...
    [0x8D, 0x41],                       // ...and the bottom half
    [0x97, 0x7F, 0x9E, 0x87, 0x41],     // hold: the codes show the held mosaic
    [0x98, 0x41],                       // concealed
  ];
  rows.forEach((codes, r) => codes.forEach((c, i) => m.poke(0x7C00 + r * 40 + i, c)));
  runFrames(m, 3);
  const X = 48, Y = 9;
  const glyph = (ch, l) => (l >= 1 && l <= 8 ? font[(ch - 0x20) * 8 + l - 1] : 0);
  const letter = (ch, fg, bg, line = (l) => l) => (px, l) => {
    const fl = line(l);
    return fl !== null && glyph(ch, fl) & (0x80 >> (px >> 1)) ? fg : bg;
  };
  const mosaic = (g, fg, sep) => (px, l) => {
    const band = l < 3 ? 0 : l < 7 ? 1 : 2;
    const bit = px < 8 ? [1, 4, 16][band] : [2, 8, 64][band];
    if (!(g & bit)) return 0;
    if (sep && (l === 2 || l === 6 || l === 9 || (px & 7) < 2)) return 0;
    return fg;
  };
  const solid = (c) => () => c;
  const want = [
    [solid(0), letter(0x41, 1, 0), letter(0x42, 1, 0)],
    [solid(0), mosaic(0x7F, 7), mosaic(0x35, 7)],
    [solid(0), solid(0), mosaic(0x7F, 7, true)],
    [solid(0), solid(4), solid(4), letter(0x41, 1, 4)],
    [solid(0), letter(0x41, 7, 0, (l) => l >> 1)],
    [solid(0), letter(0x41, 7, 0, (l) => (5 + (l >> 1) <= 8 ? 5 + (l >> 1) : null))],
    [solid(0), mosaic(0x7F, 7), mosaic(0x7F, 7), mosaic(0x7F, 7), letter(0x41, 7, 0)],
    [solid(0), solid(0)],
  ];
  want.forEach((cells, r) => cells.forEach((fn, c) => {
    for (let l = 0; l < 10; l++) {
      for (let px = 0; px < 16; px++) {
        const got = m.pixel(X + c * 16 + px, Y + r * 10 + l);
        assert.equal(got, fn(px, l), `MODE 7 row ${r} character ${c}, line ${l} pixel ${px}`);
        checks++;
      }
    }
  }));
  assert.deepEqual(m.display, { x: 48, y: 9, w: 640, h: 250 }, 'MODE 7 where the MOS puts it');
  if (process.env.PNG) writePng('bbc-mode7.png', m);
  console.log('BBC MODE 7 teletext: ok');
}

console.log(`video: ok (${checks} pixel checks)`);
