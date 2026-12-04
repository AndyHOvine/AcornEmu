// The BBC Micro's picture: the 6845 CRTC ($FE00 address, $FE01 data), the
// Video ULA ($FE20 control, $FE21 palette) and the screen address wrap that
// the System VIA's addressable latch sets (bits C0 and C1).
//
// The CRTC is clocked by the machine: every 2MHz cycle when the ULA's
// control bit 4 asks for the fast clock (MODEs 0-3), every other cycle (on
// the 1MHz edge) otherwise (MODEs 4-7). Each clock is one character: the
// byte at the CRTC's address is sent through the ULA's shift register and
// drawn straight into the frame buffer with the palette and control register
// as they are at that moment, so a palette or MODE change in the middle of
// the screen shows from the character it was written in.
//
// The frame buffer `fb` holds one byte a pixel, the physical colour 0-7
// (bit 0 red, 1 green, 2 blue), FB_W x FB_H pixels at 16 MHz across (a MODE 0
// pixel; MODE 1/4 pixels are two wide, MODE 2/5 four) and one TV line down.
// It is the PAL picture a TV shows: it starts 10 us after the start of the
// horizontal sync and 23 lines after the start of the vertical sync, so the
// MOS's MODEs land 80 pixels in from the left and 17 lines down, and a
// program that moves the syncs (R2, R7) moves the picture as a TV would.
//
// Registers used: R0 horizontal total - 1, R1 characters displayed, R2 the
// horizontal sync position, R3 the sync widths (vertical in bits 4-7, 0
// meaning 16 lines), R4 vertical total - 1 (rows), R5 vertical adjust
// (lines), R6 rows displayed, R7 the vertical sync row, R8 bits 4-5 (3 turns
// the display off), R9 scan lines a row - 1, R12/R13 the start address.
// Interlace (R8 bits 0-1) is not emulated: every field is a whole number of
// lines (312 with the MOS's MODEs, 50.08 frames a second). In interlace sync
// and video mode (R8 bits 0-1 = 3, MODE 7) a row's scan lines go up in twos,
// so a row of R9 = 18 is 10 lines a field, as on the real machine. R10, R11,
// R14 and R15 make the cursor (its start and end lines, blink, address); the
// ULA's control bits 5-7 its width.
//
// MODE 7 (the ULA's teletext bit): each character goes through a teletext
// character generator in place of the shift register: colours, graphics
// (contiguous and separated), hold graphics, backgrounds, double height,
// flashing and concealing as the SAA5050 does them. The letters are drawn
// with the MOS ROM's own 8 x 8 font (when the MOS is loaded; none with the
// stub MOS), not the SAA5050's rounded 5 x 9 one. The screen address in MODE
// 7: with MA bit 13 set it is $7C00 + (MA AND $3FF).
//
// Screen addresses (as B-em's src/video.c and the hardware): a CRTC address
// MA and scan line RA give the RAM address (MA << 3) | (RA & 7). When that is
// $8000 or more (MA bit 12 set) the screen size is taken off it, so the
// screen wraps round within its own memory: 16K, 8K, 20K or 10K for C1 C0 =
// 00, 01, 10, 11 (latch bits 5 and 4; the MOS uses 20K for MODEs 0-2, 16K for
// MODE 3, 10K for MODEs 4-5 and 8K for MODE 6). Scan lines 8-15 of a row are
// blank (MODEs 3 and 6 use 10 lines a row).

export const FB_W = 800;
export const FB_H = 288;
// where the frame buffer starts: 2MHz cycles after the horizontal sync, lines after the vertical sync
const WINDOW_X = 20;
const WINDOW_Y = 23;

const SCREEN_SIZES = [0x4000, 0x2000, 0x5000, 0x2800];

// The ULA's palette index for a shift register value: bits 7, 5, 3 and 1.
const PAL_INDEX = new Uint8Array(256);
for (let s = 0; s < 256; s++) PAL_INDEX[s] = ((s >> 4) & 8) | ((s >> 3) & 4) | ((s >> 2) & 2) | ((s >> 1) & 1);

const REG_MASKS = [0xFF, 0xFF, 0xFF, 0xFF, 0x7F, 0x1F, 0x7F, 0x7F, 0xF3, 0x1F, 0x7F, 0x1F, 0x3F, 0xFF, 0x3F, 0xFF, 0x3F, 0xFF];

export class BbcVideo {
  constructor(machine) {
    this.m = machine;
    this.regs = new Uint8Array(18);
    this.palReg = new Uint8Array(16);    // what was written to $FE21 for each logical colour
    this.pal = new Uint8Array(16);       // the physical colour each logical colour shows now
    this.fb = new Uint8Array(FB_W * FB_H);
    this.width = FB_W;
    this.height = FB_H;
    this.onVsync = () => {};
    this.onFrame = () => {};
    this.reset();
  }

  reset() {
    const r = this.regs;
    r.fill(0);
    // MODE 4 (the MOS's values) until a program sets its own
    [63, 40, 49, 0x24, 38, 0, 32, 34, 0, 7, 0x20, 8, 0x0B, 0x00].forEach((v, i) => { r[i] = v; });
    this.sel = 0;
    this.ctrl = 0x88;
    this.palReg.fill(0x07);
    this.updatePalette();
    this.latch = 0x30;                   // C1 C0 (latch bits 5 and 4): 10K
    this.hc = 0;                         // character in the line
    this.sc = 0;                         // scan line in the row
    this.row = 0;                        // character row
    this.adjusting = false;
    this.adjust = 0;
    this.maLine = this.startAddress;     // the address of the line's first character
    this.vs = 0;                         // vertical sync lines left
    this.hs = 0;                         // horizontal sync characters left
    this.tvX = 0;                        // 2MHz cycles since the horizontal sync began
    this.tvY = 0;                        // lines since the vertical sync began
    this.frames = 0;
    this.frameStart = this.m.cycles;
    this.frameCycles = 0;
    this.vsyncLine = 0;                  // the CRTC line (from row 0) the last vertical sync began on
    // frames end at the vertical sync (frameCycles: the time between the last two)
    this.line = 0;                       // the CRTC line in the frame (from row 0, scan line 0)
    this.display = { x0: FB_W, y0: FB_H, x1: 0, y1: 0 };
    this.lastDisplay = { x: 0, y: 0, w: 0, h: 0 };
    this.font = null;                    // the MOS's character shapes for teletext (96 x 8 bytes)
    this.ttxBottom = false;              // this row is the bottom half of double height
    this.ttxDblInRow = false;
    this.ttxLine();
    this.fb.fill(0);
  }

  // The teletext attributes at the start of each line.
  ttxLine() {
    this.ttxFg = 7;
    this.ttxBg = 0;
    this.ttxGfx = false;
    this.ttxSep = false;
    this.ttxHold = false;
    this.ttxHeld = 0x20;
    this.ttxHeldSep = false;
    this.ttxFlash = false;
    this.ttxDbl = false;
    this.ttxConceal = false;
  }

  get startAddress() { return ((this.regs[12] << 8) | this.regs[13]) & 0x3FFF; }

  // The screen size the latch sets (bytes).
  get screenSize() { return SCREEN_SIZES[(this.latch >> 4) & 3]; }

  // CRTC clocked at 2MHz (ULA control bit 4)
  get fast() { return (this.ctrl & 0x10) !== 0; }

  // --- registers -----------------------------------------------------------------------------

  crtcWrite(addr, v) {
    if (!(addr & 1)) { this.sel = v & 0x1F; return; }
    if (this.sel < 16) this.regs[this.sel] = v & REG_MASKS[this.sel];
  }

  crtcRead(addr) {
    if (!(addr & 1)) return 0;
    // only the cursor and light pen registers read back
    return this.sel >= 14 && this.sel < 18 ? this.regs[this.sel] : 0;
  }

  ulaWrite(addr, v) {
    if (!(addr & 1)) {
      const flash = (this.ctrl ^ v) & 1;
      this.ctrl = v;
      if (flash) this.updatePalette();
    } else {
      const i = v >> 4;
      this.palReg[i] = v & 15;
      this.pal[i] = this.physical(v & 15);
    }
  }

  // A palette register's colour: the low 3 bits are the colour inverted; with
  // bit 3 set it is a flashing colour, which shows the other colour (not
  // inverted) while control bit 0 is set.
  physical(v) {
    return (v & 8) && (this.ctrl & 1) ? v & 7 : (v & 7) ^ 7;
  }

  updatePalette() {
    for (let i = 0; i < 16; i++) this.pal[i] = this.physical(this.palReg[i]);
  }

  // --- the CRTC's clock ------------------------------------------------------------------------

  // One character clock.
  clock() {
    const r = this.regs;
    // the TV's horizontal position: 2MHz cycles since the horizontal sync
    if (this.hc === r[2]) this.hsyncStart();
    if (this.hc === 0) this.ttxLine();
    this.draw();
    this.tvX += this.fast ? 1 : 2;
    if (this.tvX >= 160) this.tvLine();   // no horizontal sync: the TV makes its own
    if (++this.hc > r[0]) this.endLine();
  }

  hsyncStart() {
    if (this.tvX < 60) return;              // a TV ignores a second sync so soon
    this.tvLine();
  }

  tvLine() {
    this.tvX = 0;
    if (++this.tvY >= 340) this.tvY = 0;    // no vertical sync: the TV rolls on its own
  }

  endLine() {
    const r = this.regs;
    this.hc = 0;
    this.line++;
    if (this.vs > 0 && --this.vs === 0) this.onVsync(false);
    if (this.adjusting) {
      if (++this.adjust >= r[5]) this.newFrame();
      return;
    }
    const iv = (r[8] & 3) === 3;
    if (iv ? this.sc + 2 > r[9] : this.sc === r[9]) {
      this.sc = 0;
      this.ttxBottom = this.ttxDblInRow && !this.ttxBottom;
      this.ttxDblInRow = false;
      this.maLine = (this.maLine + r[1]) & 0x3FFF;
      this.row = (this.row + 1) & 0x7F;
      if (this.row === ((r[4] + 1) & 0x7F)) {
        if (r[5]) { this.adjusting = true; this.adjust = 0; } else { this.newFrame(); return; }
      }
      this.checkVsync();
    } else {
      this.sc = (this.sc + (iv ? 2 : 1)) & 0x1F;
    }
  }

  checkVsync() {
    if (this.row === this.regs[7] && this.vs === 0 && !this.adjusting) {
      this.vs = (this.regs[3] >> 4) || 16;
      this.vsyncLine = this.line;
      this.tvY = 0;
      this.onVsync(true);
      this.endFrame();
    }
  }

  // A frame ends as the vertical sync starts: the frame buffer then holds
  // one whole field (it starts 23 lines after the sync).
  endFrame() {
    const now = this.m.cycles;
    this.frameCycles = now - this.frameStart;
    this.frameStart = now;
    this.frames++;
    const d = this.display;
    this.lastDisplay = d.x1 > d.x0 ? { x: d.x0, y: d.y0, w: d.x1 - d.x0, h: d.y1 - d.y0 } : { x: 0, y: 0, w: 0, h: 0 };
    this.display = { x0: FB_W, y0: FB_H, x1: 0, y1: 0 };
    this.onFrame();
  }

  newFrame() {
    this.adjusting = false;
    this.row = 0;
    this.sc = 0;
    this.line = 0;
    this.maLine = this.startAddress;
    this.ttxBottom = false;
    this.ttxDblInRow = false;
    this.checkVsync();
  }

  // --- drawing ---------------------------------------------------------------------------------

  draw() {
    const y = this.tvY - WINDOW_Y;
    if (y < 0 || y >= FB_H) return;
    const w = this.fast ? 8 : 16;
    let x = (this.tvX - WINDOW_X) * 8;
    if (x < 0 || x + w > FB_W) return;
    const fb = this.fb;
    let o = y * FB_W + x;
    const r = this.regs;
    const teletext = (this.ctrl & 2) !== 0;
    // the display area (its rectangle kept for the page) and the lines in it that show
    const inDisplay = this.hc < r[1] && this.row < r[6] && !this.adjusting && (r[8] & 0x30) !== 0x30;
    if (inDisplay) {
      const d = this.display;
      if (x < d.x0) d.x0 = x;
      if (x + w > d.x1) d.x1 = x + w;
      if (y < d.y0) d.y0 = y;
      if (y + 1 > d.y1) d.y1 = y + 1;
    }
    if (!inDisplay || !(teletext || this.sc < 8)) {
      fb.fill(0, o, o + w);
      return;
    }
    const ma = (this.maLine + this.hc) & 0x3FFF;
    const start = o;
    if (teletext) {
      const addr = ma & 0x2000 ? 0x7C00 | (ma & 0x3FF) : ((ma << 3) | (this.sc & 7)) & 0x7FFF;
      this.drawTeletext(this.m.mem[addr] & 0x7F, o, w);
    } else {
      let addr = (ma << 3) | (this.sc & 7);
      if (addr & 0x8000) addr -= this.screenSize;
      let s = this.m.mem[addr & 0x7FFF];
      // pixel width in frame buffer pixels: 16, 8, 4 or 2 MHz pixels
      const pw = 8 >> ((this.ctrl >> 2) & 3);
      const pal = this.pal;
      for (let i = 0; i < w; i += pw) {
        const c = pal[PAL_INDEX[s]];
        for (let k = 0; k < pw; k++) fb[o++] = c;
        s = ((s << 1) | 1) & 0xFF;
      }
    }
    if (this.ctrl & 0xE0) this.drawCursor(ma, start, w);
  }

  // The cursor: on the characters from the cursor address, as many as the
  // ULA's control bits 5-7 ask (bit 7 one, bit 6 one more, bit 5 two more),
  // on scan lines R10 (bits 0-4) to R11, blinking as R10 bits 5-6 say.
  drawCursor(ma, o, w) {
    const r = this.regs;
    const blink = (r[10] >> 5) & 3;
    if (blink === 1) return;
    if (blink === 2 && (this.frames & 8)) return;
    if (blink === 3 && (this.frames & 16)) return;
    const n = ma - (((r[14] << 8) | r[15]) & 0x3FFF);
    const width = ((this.ctrl >> 7) & 1) + ((this.ctrl >> 6) & 1) + ((this.ctrl >> 5) & 1) * 2;
    if (n < 0 || n >= width) return;
    const line = (r[8] & 3) === 3 ? this.sc & ~1 : this.sc;
    if (line < (r[10] & 31) || line > r[11]) return;
    const fb = this.fb;
    for (let i = 0; i < w; i++) fb[o + i] ^= 7;
  }

  // One teletext character (code 0-127) into w frame buffer pixels.
  drawTeletext(c, o, w) {
    let glyph = c;
    let gfx = this.ttxGfx;
    let sep = this.ttxSep;
    if (c < 0x20) {
      // "set at" codes change this character
      switch (c) {
        case 0x09: this.ttxFlash = false; break;
        case 0x0C: if (this.ttxDbl) this.ttxHeld = 0x20; this.ttxDbl = false; break;
        case 0x18: this.ttxConceal = true; break;
        case 0x19: this.ttxSep = false; break;
        case 0x1A: this.ttxSep = true; break;
        case 0x1C: this.ttxBg = 0; break;
        case 0x1D: this.ttxBg = this.ttxFg; break;
        case 0x1E: this.ttxHold = true; break;
        default: break;
      }
      gfx = this.ttxGfx;
      if (this.ttxHold && gfx) { glyph = this.ttxHeld; sep = this.ttxHeldSep; } else glyph = 0x20;
    } else if (gfx && (c & 0x20)) {
      this.ttxHeld = c;
      this.ttxHeldSep = sep;
    }
    this.ttxCell(glyph, gfx && (glyph & 0x20) !== 0, sep, o, w);
    if (c < 0x20) {
      // "set after" codes change the next character
      if (c >= 0x01 && c <= 0x07) {
        if (this.ttxGfx) this.ttxHeld = 0x20;
        this.ttxFg = c; this.ttxGfx = false; this.ttxConceal = false;
      } else if (c >= 0x11 && c <= 0x17) {
        if (!this.ttxGfx) this.ttxHeld = 0x20;
        this.ttxFg = c & 7; this.ttxGfx = true; this.ttxConceal = false;
      } else if (c === 0x08) this.ttxFlash = true;
      else if (c === 0x0D) {
        if (!this.ttxDbl) this.ttxHeld = 0x20;
        this.ttxDbl = true;
        this.ttxDblInRow = true;
      } else if (c === 0x1F) this.ttxHold = false;
    }
  }

  ttxCell(glyph, mosaic, sep, o, w) {
    const fb = this.fb;
    const fg = this.ttxFg, bg = this.ttxBg;
    let line = (this.regs[8] & 3) === 3 ? this.sc >> 1 : this.sc;
    let bits = 0;     // 16 pixels, bit 15 the leftmost
    let hidden = this.ttxConceal || (this.ttxFlash && (this.frames % 64) < 16);
    if (this.ttxBottom) {
      if (!this.ttxDbl) hidden = true;
      else line = 5 + (line >> 1);
    } else if (this.ttxDbl) line >>= 1;
    if (!hidden && line < 10) {
      if (mosaic) {
        const band = line < 3 ? 0 : line < 7 ? 1 : 2;
        const left = glyph & [0x01, 0x04, 0x10][band], right = glyph & [0x02, 0x08, 0x40][band];
        if (left) bits |= 0xFF00;
        if (right) bits |= 0x00FF;
        if (sep) {
          bits &= 0x3F3F;
          if (line === 2 || line === 6 || line === 9) bits = 0;
        }
      } else if (this.font && line >= 1 && line <= 8 && glyph >= 0x20) {
        const row = this.font[(glyph - 0x20) * 8 + line - 1];
        for (let i = 0; i < 8; i++) if (row & (0x80 >> i)) bits |= 0xC000 >> (i * 2);
      }
    }
    const step = 16 / w;
    for (let i = 0; i < w; i++) fb[o + i] = bits & (0x8000 >> Math.floor(i * step)) ? fg : bg;
  }
}
