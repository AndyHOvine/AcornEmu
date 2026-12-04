// The Acorn Electron's ULA: the picture, the interrupts, the sound, the
// cassette registers and the ROM paging, at $FE00-$FE0F (repeated to $FEFF).
//
// Timing follows Dominic Plunkett's and David Banks's FPGA replacement ULA
// (hoglet67/ElectronFpga, src/common/ElectronULA.vhd, checked on real
// Electrons), with Elkulator's and the Electron Advanced User Guide's
// descriptions of the registers:
//   - a line is 64 us (128 2MHz cycles); 40 us of it (cycles 0-79) is the
//     picture; a frame is 312 lines (the ULA's interlace is not emulated),
//     19968 us, 50.08 frames a second; line 0 is the picture's first line
//   - the horizontal sync starts 48 us into the line (cycle 96), the vertical
//     sync at line 281 (as the real ULA)
//   - display end interrupt (status bit 2): at the start of the horizontal sync
//     of the picture's last line, line 255 (249 in MODEs 3 and 6), i.e. cycle
//     96 of that line
//   - real time clock interrupt (status bit 3): at the start of line 99
//     (ElectrEm, quoted in MAME's electron_ula.cpp, puts it at the end of
//     line 99; Elkulator and the FPGA ULA at the start of line 99)
//   - in MODEs 0-3 the ULA reads the screen for the whole of the picture's
//     part of a line (80 bytes in 40 us), so the CPU gets no RAM then; in
//     MODEs 4-6 it reads 40 bytes, every other 2MHz cycle, and the CPU has the
//     others (see Electron.contended in acorn.js)
//
// The frame buffer is as the BBC's (see bbcvideo.js): physical colours 0-7,
// FB_W x FB_H, 16 MHz pixels across, the picture's first line 17 lines down
// and its first pixel 80 across.

import { FB_W, FB_H } from './bbcvideo.js';

const WINDOW_X = 10;          // 2MHz cycles before the picture's first that the frame buffer starts
const WINDOW_Y = 17;          // lines before the picture's first line
const LINES = 312;
const HSYNC = 96;             // cycle of the line the horizontal sync starts
const RTC_LINE = 99;
const VSYNC_LINE = 281;       // a frame ends as the vertical sync starts (see endLine)

export const INT_MASTER = 0x01, INT_POWER_ON = 0x02, INT_DISPLAY_END = 0x04, INT_RTC = 0x08;
export const INT_RX_FULL = 0x10, INT_TX_EMPTY = 0x20, INT_HIGH_TONE = 0x40;

// MODE: bytes of screen memory, bytes a line, scan lines a row, bits a pixel
export const ELK_MODES = [
  { size: 0x5000, bytes: 80, rows: 8, bpp: 1 },
  { size: 0x5000, bytes: 80, rows: 8, bpp: 2 },
  { size: 0x5000, bytes: 80, rows: 8, bpp: 4 },
  { size: 0x4000, bytes: 80, rows: 10, bpp: 1 },
  { size: 0x2800, bytes: 40, rows: 8, bpp: 1 },
  { size: 0x2800, bytes: 40, rows: 8, bpp: 2 },
  { size: 0x2000, bytes: 40, rows: 10, bpp: 1 },
  { size: 0x2000, bytes: 40, rows: 10, bpp: 1 },
];

const PAL_INDEX = new Uint8Array(256);
for (let s = 0; s < 256; s++) PAL_INDEX[s] = ((s >> 4) & 8) | ((s >> 3) & 4) | ((s >> 2) & 2) | ((s >> 1) & 1);
// the index bits a pixel uses: 2 colours bit 7, 4 colours bits 7 and 3, 16 colours all four
const BPP_MASK = { 1: 8, 2: 10, 4: 15 };

// Palette registers $FE08-$FE0F: each pair sets four logical colours, a 0 bit
// turning a colour component on. [logical colours a, b, c, d] for each pair;
// the even register has a's and b's blue (bits 4, 5), c's and d's blue (6, 7)
// and c's and d's green (2, 3); the odd one a's and b's red (0, 1), c's and
// d's red (2, 3) and a's and b's green (4, 5).
const PAL_GROUPS = [[0, 2, 8, 10], [4, 6, 12, 14], [5, 7, 13, 15], [1, 3, 9, 11]];

export class ElectronUla {
  constructor(machine) {
    this.m = machine;
    this.fb = new Uint8Array(FB_W * FB_H);
    this.width = FB_W;
    this.height = FB_H;
    this.pal = new Uint8Array(16);
    this.palRegs = new Uint8Array(16);
    this.onFrame = () => {};
    this.onIrq = () => {};
    this.reset();
  }

  reset() {
    this.isr = INT_POWER_ON;
    this.ier = 0;
    this.addrLo = 0;
    this.addrHi = 0;
    this.mode = 6;
    this.misc = 0;
    this.page = 10;             // the last value written to $FE05's low nibble
    this.extRom = false;        // an external ROM (0-7, 12-15) is paged
    this.intRom = 10;           // the internal one (8-11) that shows when no external one is
    this.soundDivider = 0;
    this.palRegs.fill(0xFF);
    this.pal.fill(0);
    this.cycle = 0;             // 2MHz cycle in the line
    this.line = 0;              // line in the frame (0 the picture's first)
    this.rowAddr = this.screenStart;
    this.charRow = 0;
    this.frames = 0;
    this.frameStart = this.m.cycles;
    this.frameCycles = LINES * 128;
    this.rxData = 0;
    this.txData = 0;
    this.irqOut = false;
    this.fb.fill(0);
    this.lastDisplay = { x: 80, y: 17, w: 640, h: 256 };
  }

  get modeInfo() { return ELK_MODES[this.mode]; }

  // The screen start from $FE02 (bits 5-7 address bits 6-8) and $FE03 (bits 0-5 address bits 9-14).
  get screenStart() { return ((this.addrLo & 0xE0) << 1) | ((this.addrHi & 0x3F) << 9); }

  // The sound is on (comms mode 01 in $FE07 bits 1-2).
  get soundOn() { return (this.misc & 6) === 2; }

  // The cassette motor (bit 6 of $FE07).
  get motor() { return (this.misc & 0x40) !== 0; }

  // The picture's lines in this MODE: 256, or 250 in MODEs 3 and 6.
  get pictureLines() { return this.modeInfo.rows === 10 ? 250 : 256; }

  // True while the ULA is reading the screen for MODEs 0-3: no CPU RAM access.
  contended() {
    const mi = this.modeInfo;
    return mi.bytes === 80 && this.cycle < 80 && this.line < this.pictureLines && this.charRow < 8;
  }

  // --- interrupts -------------------------------------------------------------------------------

  updateIrq() {
    if (this.isr & this.ier & 0x7C) this.isr |= INT_MASTER; else this.isr &= ~INT_MASTER;
    const on = (this.isr & INT_MASTER) !== 0;
    if (on !== this.irqOut) { this.irqOut = on; this.onIrq(on); }
  }

  raise(bits) { this.isr |= bits; this.updateIrq(); }

  // --- registers --------------------------------------------------------------------------------

  read(addr) {
    switch (addr & 15) {
      case 0: {
        const v = this.isr | 0x80;
        this.isr &= ~INT_POWER_ON;   // the power-on flag clears once read
        return v;
      }
      case 4:
        this.isr &= ~INT_RX_FULL;
        this.updateIrq();
        return this.rxData;
      default:
        return 0xFE;
    }
  }

  peek(addr) {
    return (addr & 15) === 0 ? this.isr | 0x80 : (addr & 15) === 4 ? this.rxData : 0xFE;
  }

  write(addr, v) {
    switch (addr & 15) {
      case 0: this.ier = v & 0x7C; this.updateIrq(); break;
      case 2: this.addrLo = v & 0xE0; break;
      case 3: this.addrHi = v & 0x3F; break;
      case 4:
        this.txData = v;
        this.isr &= ~INT_TX_EMPTY;
        this.updateIrq();
        break;
      case 5: {
        if (v & 0x10) this.isr &= ~INT_DISPLAY_END;
        if (v & 0x20) this.isr &= ~INT_RTC;
        if (v & 0x40) this.isr &= ~INT_HIGH_TONE;
        this.updateIrq();
        // ROM paging: 12-15 page an external ROM; 8-11 the internal ones
        // (8 and 9 the keyboard, 10 and 11 BASIC). 0-7 only change the
        // external ROM: to page one, page 12-15 first (the MOS does).
        const n = v & 15;
        if (n >= 12) { this.extRom = true; this.page = n; }
        else if (n >= 8) { this.extRom = false; this.intRom = n; this.page = n; }
        else if (this.extRom) this.page = n;
        else this.page = n;
        break;
      }
      case 6: this.m.sound.setDivider(v, this.m.cycles); break;
      case 7: {
        const old = this.misc;
        this.misc = v;
        this.mode = (v >> 3) & 7;
        if ((old ^ v) & 6) this.m.sound.setOn(this.soundOn, this.m.cycles);
        if ((old ^ v) & 0x40) this.m.tape && this.m.tape.setMotor(this.motor);
        break;
      }
      default: {
        // palette
        const g = PAL_GROUPS[(addr >> 1) & 3], p = this.pal;
        this.palRegs[addr & 15] = v;
        if (!(addr & 1)) {
          p[g[0]] &= ~4; p[g[1]] &= ~4; p[g[2]] &= ~6; p[g[3]] &= ~6;
          if (!(v & 0x10)) p[g[0]] |= 4;
          if (!(v & 0x20)) p[g[1]] |= 4;
          if (!(v & 0x40)) p[g[2]] |= 4;
          if (!(v & 0x80)) p[g[3]] |= 4;
          if (!(v & 0x04)) p[g[2]] |= 2;
          if (!(v & 0x08)) p[g[3]] |= 2;
        } else {
          p[g[0]] &= ~3; p[g[1]] &= ~3; p[g[2]] &= ~1; p[g[3]] &= ~1;
          if (!(v & 0x01)) p[g[0]] |= 1;
          if (!(v & 0x02)) p[g[1]] |= 1;
          if (!(v & 0x04)) p[g[2]] |= 1;
          if (!(v & 0x08)) p[g[3]] |= 1;
          if (!(v & 0x10)) p[g[0]] |= 2;
          if (!(v & 0x20)) p[g[1]] |= 2;
        }
      }
    }
  }

  // The keyboard is read through $8000-$BFFF while ROM 8 or 9 is paged.
  get keyboardPaged() { return !this.extRom && (this.intRom & 0x0E) === 8; }

  // --- timing (one 2MHz cycle) -----------------------------------------------------------------

  tick() {
    this.draw();
    const c = ++this.cycle;
    if (c === HSYNC) {
      if (this.line === this.pictureLines - 1) this.raise(INT_DISPLAY_END);
    } else if (c === 128) {
      this.cycle = 0;
      this.endLine();
    }
  }

  endLine() {
    const mi = this.modeInfo;
    this.line++;
    if (this.line < this.pictureLines) {
      if (++this.charRow >= mi.rows) {
        this.charRow = 0;
        this.rowAddr += mi.bytes * 8;
        if (this.rowAddr & 0x8000) this.rowAddr -= mi.size;
      }
    }
    if (this.line === RTC_LINE) this.raise(INT_RTC);
    if (this.line === VSYNC_LINE) {
      // the frame buffer (from line 295 to 270) holds one whole field now
      const now = this.m.cycles;
      this.frameCycles = now - this.frameStart;
      this.frameStart = now;
      this.frames++;
      this.onFrame();
    }
    if (this.line === LINES) {
      this.line = 0;
      this.charRow = 0;
      this.rowAddr = this.screenStart;
    }
  }

  draw() {
    const y = this.line + WINDOW_Y - (this.line >= LINES - WINDOW_Y ? LINES : 0);
    if (y < 0 || y >= FB_H) return;
    const x = (this.cycle + WINDOW_X) * 8;
    if (x + 8 > FB_W) return;
    const fb = this.fb;
    let o = y * FB_W + x;
    const mi = this.modeInfo;
    const c = this.cycle;
    if (c >= 80 || this.line >= this.pictureLines || this.charRow >= 8) {
      fb.fill(0, o, o + 8);
      return;
    }
    // MODEs 4-6 read a byte every 1 us, drawn over two cycles
    const half = mi.bytes === 40 ? c & 1 : 0;
    const col = mi.bytes === 40 ? c >> 1 : c;
    let addr = this.rowAddr + col * 8 + this.charRow;
    if (addr & 0x8000) addr -= mi.size;
    let s = this.m.mem[addr & 0x7FFF];
    // pixel width in frame buffer pixels
    const pw = (mi.bytes === 40 ? 2 : 1) * mi.bpp;
    const mask = BPP_MASK[mi.bpp];
    const pal = this.pal;
    // skip the first half's pixels
    let skip = half * 8;
    while (skip > 0) { s = (s << 1) & 0xFF; skip -= pw; }
    for (let i = 0; i < 8; i += pw) {
      const v = pal[PAL_INDEX[s] & mask];
      for (let k = 0; k < pw && i + k < 8; k++) fb[o++] = v;
      s = (s << 1) & 0xFF;
    }
  }
}
