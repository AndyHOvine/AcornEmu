// The BBC Micro Model B and the Acorn Electron (PAL, 50 Hz): memory, the
// sideways ROM / RAM slots, the I/O, the bus timing, the keyboards, joysticks,
// discs and tapes, the stub MOS and the Node API that Hewco BASIC's tests and
// debugger drive. Independent of the browser.
//
// The bus: each CPU read or write is one call, and the machine runs the rest
// of the hardware for as many 2MHz cycles as the access takes (tick):
//   BBC Micro: RAM, the ROMs and the fast I/O at 2MHz (one cycle); the slow
//   (1MHz) parts of SHEILA ($FE00-$FE1F CRTC, ACIA and serial ULA,
//   $FE40-$FE7F the VIAs, $FEC0-$FEDF the ADC) and FRED / JIM ($FC00-$FDFF)
//   stretch the cycle to end on the 1MHz clock: 2 or 3 cycles, as on the
//   real machine (the "cycle stretching" in B-em and jsbeeb, and the BBC
//   Micro Service Manual's timing). The CRTC runs at 2MHz or 1MHz as the
//   Video ULA's control bit 4 says; the VIAs at 1MHz.
//   Electron: the ROMs at 2MHz; RAM, I/O ($FC00-$FEFF) and the keyboard at
//   1MHz (2 or 3 cycles, ending on the 1MHz clock); and in MODEs 0-3 a RAM
//   access waits while the ULA is reading the screen (the picture's 40 us of
//   each of its lines but the blank ones between text rows of MODE 3): the
//   CPU gets no RAM then (see elkula.js for the sources).
//
// Memory map:
//   $0000-$7FFF RAM (32K)
//   $8000-$BFFF the sideways slot paged (16 slots; ROMSEL $FE30 on the BBC,
//               $FE05 on the Electron, where slots 8 and 9 are the keyboard)
//   $C000-$FBFF the MOS        $FC00-$FEFF I/O       $FF00-$FFFF the MOS
//   BBC slots: BASIC 15, DFS 14 (with the ROMs), sideways RAM 4-7 (default).
//   Electron slots: BASIC 10 and 11, the keyboard 8 and 9, sideways RAM 4-7.
//
// `mem` is memory as the CPU sees it: the paged slot is copied in at $8000
// when it is paged (and a RAM slot copied back out when it is paged away).
//
// Without the Acorn ROMs the machine runs AcornEmu's stub MOS (stubmos.js),
// with OSFILE and OSCLI run here in JavaScript (hleOsfile, hleOscli) so a
// program can load its files from a disc or tape put in.

import { Cpu6502 } from './cpu6502.js';
import { Via6522 } from './via6522.js';
import { BbcVideo, FB_W, FB_H } from './bbcvideo.js';
import { ElectronUla, INT_RX_FULL, INT_HIGH_TONE } from './elkula.js';
import { Sn76489, ElectronSound } from './sound.js';
import { Fdc8271 } from './fdc8271.js';
import { Acia6850, Tape } from './tape.js';
import { stubMos } from './stubmos.js';
import { keyTable, BBC_CHARS, ELECTRON_CHARS } from './keys.js';
import {
  Disc, detectType, parseUef, tapeFiles, starCommands, basicLines, textLines, runTarget, chainTarget, splitName, makeUef,
} from './media.js';
import { saveFields, loadFields } from './state.js';

export { FB_W, FB_H };

const STATE_VERSION = 1;

export const CLOCK = 2000000;

const JOY_UP = 1, JOY_DOWN = 2, JOY_LEFT = 4, JOY_RIGHT = 8, JOY_FIRE = 16;
export const JOY = { UP: JOY_UP, DOWN: JOY_DOWN, LEFT: JOY_LEFT, RIGHT: JOY_RIGHT, FIRE: JOY_FIRE };

// The physical colours 0-7 (bit 0 red, bit 1 green, bit 2 blue).
export const PALETTE = [
  [0, 0, 0], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];

export const MODELS = {
  bbc: { name: 'BBC Micro Model B' },
  electron: { name: 'Acorn Electron' },
};

const IRQ_SYSVIA = 1, IRQ_USERVIA = 2, IRQ_ACIA = 4;

// SHEILA's 1MHz (slow) parts, a flag for each 32 bytes from $FE00.
const BBC_SLOW = [true, false, true, true, false, false, true, false];

// The MOS's OSWORD entry: BASIC reads each line it is typed with OSWORD 0 (A = 0).
const READY_ROM = 0xFFF1;

// An empty ROM socket reads as the high byte of the address.
const EMPTY = new Uint8Array(0x4000);
for (let i = 0; i < 0x4000; i++) EMPTY[i] = (0x8000 + i) >> 8;

// Frames a typed key is held and then let go.
const TYPE_HOLD = 3, TYPE_GAP = 2;

export class Acorn {
  // model: 'bbc' or 'electron'
  // roms: { os, basic, dfs } as Uint8Arrays (16K each); without `os` the stub MOS runs
  // joystick: 'adc' (the BBC's analogue port, the Electron's Plus 1), 'firstbyte' (Electron) or 'none'
  // swram: the sideways slots that are RAM (default [4, 5, 6, 7]; [] for none)
  // tapeSpeed: 'fast' (default) or 'real'
  // links: the BBC's keyboard links (8 bits, default 0: MODE 7 at power on)
  constructor({ model = 'bbc', roms = {}, joystick = 'adc', swram, sampleRate = 48000, tapeSpeed = 'fast', links = 0 } = {}) {
    this.model = model === 'electron' ? 'electron' : 'bbc';
    this.elk = this.model === 'electron';
    this.joystick = joystick === 'none' || (joystick === 'firstbyte' && this.elk) ? joystick : 'adc';
    this.links = links & 0xFF;
    this.roms = { os: roms.os || null, basic: roms.basic || null, dfs: this.elk ? null : roms.dfs || null };
    this.hasRoms = !!this.roms.os;
    this.clock = CLOCK;
    this.cycles = 0;
    this.frames = 0;
    this.frameDone = false;
    this.cyclesPerFrame = this.elk ? 312 * 128 : 312 * 128;
    this.mem = new Uint8Array(0x10000);

    // the sideways slots
    this.slots = new Array(16).fill(null);
    this.slotRam = new Uint8Array(16);
    this.slotRom = new Uint8Array(16);
    if (this.hasRoms) {
      this.os = rom16(this.roms.os);
      if (this.elk) {
        if (this.roms.basic) { this.setRom(10, this.roms.basic); this.setRom(11, this.roms.basic); }
      } else {
        if (this.roms.basic) this.setRom(15, this.roms.basic);
        if (this.roms.dfs) this.setRom(14, this.roms.dfs);
      }
      this.stub = null;
    } else {
      const s = stubMos(this.model);
      this.os = s.rom;
      this.stub = s.labels;
    }
    const ram = (swram === undefined ? [4, 5, 6, 7] : swram).map((n) => n & 15).filter((n) => !this.slotRom[n]);
    for (const n of ram) { this.slotRam[n] = 1; this.slots[n] = new Uint8Array(0x4000); }
    this.romsel = 0;

    this.keys = keyTable(this.model);
    this.charKeys = this.elk ? ELECTRON_CHARS : BBC_CHARS;
    this.keyCount = new Uint8Array(128);
    this.keyDown = new Uint8Array(128);     // BBC: by internal key number
    this.colKeys = new Uint8Array(16);      // BBC: keys held in rows 1-7 of each column
    this.elkCols = new Uint8Array(14);      // Electron: the four rows of each column
    this.joy = 0;
    this.typeQueue = [];
    this.typing = null;
    this.timedKeys = [];
    this.readyHandlers = [];
    this.readyCount = 0;
    this.messages = [];

    this.cpu = new Cpu6502(this);
    this.cpu.trapFlags = new Uint8Array(0x10000);
    if (this.stub) {
      for (const k of ['idle', 'osfile', 'oscli', 'autorun']) this.cpu.trapFlags[this.stub[k]] = 1;
    } else {
      this.cpu.trapFlags[READY_ROM] = 1;
    }
    this.cpu.onTrap = (pc) => this.trap(pc);

    this.tape = new Tape(this.elk ? {
      tone: () => { if (!(this.ula.misc & 6)) this.ula.raise(INT_HIGH_TONE); },
      byte: (v) => {
        if (this.ula.misc & 6) return;
        this.ula.rxData = v;
        this.ula.isr &= ~INT_HIGH_TONE;
        this.ula.raise(INT_RX_FULL);
      },
      gap: () => {},
    } : {
      tone: () => { if (!(this.serialUla & 0x40)) this.acia.dcdHigh(); },
      byte: (v) => { if (!(this.serialUla & 0x40)) { this.acia.dcdLow(); this.acia.receive(v); } },
      gap: () => {},
    });
    this.tape.fast = tapeSpeed !== 'real';
    this.disc = null;
    this.tapeBytes = null;
    this.tapeList = [];
    this.tapePos = 0;

    if (this.elk) {
      this.sound = new ElectronSound(sampleRate);
      this.ula = new ElectronUla(this);
      this.video = this.ula;
    } else {
      this.sound = new Sn76489(sampleRate);
      this.video = new BbcVideo(this);
      if (this.hasRoms) this.video.font = this.os.subarray(0, 0x300);
      this.sysvia = new Via6522();
      this.uservia = new Via6522();
      this.acia = new Acia6850();
      this.fdc = new Fdc8271(this);
    }
    this.wire();
    this.hardReset();
  }

  setRom(slot, bytes) {
    this.slots[slot] = rom16(bytes);
    this.slotRom[slot] = 1;
    this.slotRam[slot] = 0;
  }

  wire() {
    const cpu = this.cpu;
    if (this.elk) {
      this.ula.onIrq = (on) => cpu.setIrq(1, on);
      this.ula.onFrame = () => this.endFrame(this.ula.frameCycles);
      return;
    }
    const sv = this.sysvia, uv = this.uservia, video = this.video;
    // System VIA port A: the slow data bus. With the keyboard enabled (latch
    // bit 3 low) bits 0-6 pick a key and bit 7 reads 1 if it is held.
    sv.readPA = (drive) => {
      if (this.latch & 8) return drive;
      const k = drive & 0x7F;
      return (drive & 0x7F) | (this.bbcKeyHeld(k) ? 0x80 : 0);
    };
    sv.onPA = (pins) => {
      this.sdb = pins;
      if (!(this.latch & 8)) this.updateKeyCA2();
    };
    // Port B: bits 0-3 write the addressable latch; bits 4 and 5 are the
    // joystick fire buttons (low when pressed); 6 and 7 the speech chip (none).
    sv.readPB = (drive) => (this.joystick !== 'none' && (this.joy & JOY_FIRE) ? drive & ~0x10 : drive);
    sv.onPB = (pins) => {
      const old = this.latch;
      const bit = 1 << (pins & 7);
      this.latch = pins & 8 ? old | bit : old & ~bit;
      if (old === this.latch) return;
      // the sound chip takes the slow data bus as its write enable goes low
      if ((old & 1) && !(this.latch & 1)) this.sound.write(this.sdb, this.cycles);
      video.latch = this.latch;
      if ((old ^ this.latch) & 8) this.updateKeyCA2();
    };
    sv.onIrq = (on) => cpu.setIrq(IRQ_SYSVIA, on);
    uv.onIrq = (on) => cpu.setIrq(IRQ_USERVIA, on);
    this.acia.onIrq = (on) => cpu.setIrq(IRQ_ACIA, on);
    // the vertical sync reaches CA1 through an inverter: the interrupt (CA1
    // falling, as the MOS sets the PCR) comes as the sync starts
    video.onVsync = (on) => sv.setCA1(on ? 0 : 1);
    video.onFrame = () => this.endFrame(video.frameCycles);
  }

  // --- the bus (each call is one CPU access) -------------------------------------------------

  tick() {
    const c = ++this.cycles;
    if (this.elk) {
      this.ula.tick();
      if (this.plus1Time && --this.plus1Time === 0) this.plus1Status &= ~0x40;
    } else {
      const v = this.video;
      if (v.ctrl & 0x10) v.clock(); else if (!(c & 1)) v.clock();
      if (!(c & 1)) {
        this.sysvia.tick();
        this.uservia.tick();
        // the keyboard's own scan: CA2 rises when the column it is on has a key held
        if (this.latch & 8) {
          this.scanCol = (this.scanCol + 1) & 15;
          this.sysvia.inputCA2(this.colKeys[this.scanCol] ? 1 : 0);
        }
      }
      if (this.fdc.time && --this.fdc.time === 0) this.fdc.step();
      if (this.adcTime && --this.adcTime === 0) this.adcDone();
    }
    if (this.tape.motor && --this.tape.time <= 0) {
      this.tape.slowed = this.elk && this.ula.modeInfo.bytes === 80;
      this.tape.next();
    }
    const cpu = this.cpu;
    cpu.irqSample = cpu.irq !== 0;
    cpu.nmiSample = cpu.nmiEdge;
  }

  // A 1MHz access: the cycle stretched to end on the 1MHz clock (2 or 3 cycles).
  slowCycle() {
    this.tick();
    do this.tick(); while (this.cycles & 1);
  }

  // An Electron RAM access: 1MHz, and none while the ULA reads the screen in MODEs 0-3.
  ramCycle() {
    this.tick();
    do this.tick(); while ((this.cycles & 1) || this.ula.contended());
  }

  read(addr) {
    if (this.elk) {
      if (addr < 0x8000) { this.ramCycle(); return this.mem[addr]; }
      if (addr < 0xC000) {
        if (this.kbPaged) { this.slowCycle(); return this.elkKeys(addr); }
        this.tick();
        return this.mem[addr];
      }
      if (addr >= 0xFC00 && addr < 0xFF00) { this.slowCycle(); return this.elkIoRead(addr); }
      this.tick();
      return this.mem[addr];
    }
    if (addr >= 0xFC00 && addr < 0xFF00) {
      if (addr < 0xFE00 || BBC_SLOW[(addr >> 5) & 7]) this.slowCycle(); else this.tick();
      return this.bbcIoRead(addr);
    }
    this.tick();
    return this.mem[addr];
  }

  write(addr, v) {
    if (this.elk) {
      if (addr < 0x8000) { this.ramCycle(); this.mem[addr] = v; return; }
      if (addr >= 0xFC00 && addr < 0xFF00) { this.slowCycle(); this.elkIoWrite(addr, v); return; }
      this.tick();
      if (addr < 0xC000 && this.slotRam[this.romsel] && !this.kbPaged) this.mem[addr] = v;
      return;
    }
    if (addr >= 0xFC00 && addr < 0xFF00) {
      if (addr < 0xFE00 || BBC_SLOW[(addr >> 5) & 7]) this.slowCycle(); else this.tick();
      this.bbcIoWrite(addr, v);
      return;
    }
    this.tick();
    if (addr < 0x8000 || (addr < 0xC000 && this.slotRam[this.romsel])) this.mem[addr] = v;
  }

  // --- BBC I/O (SHEILA $FExx; FRED and JIM, $FC and $FD, hold nothing) -------------------------

  bbcIoRead(addr) {
    if (addr < 0xFE00) return 0xFF;
    switch (addr & 0xFFE0) {
      case 0xFE00:
        if (addr < 0xFE08) return this.video.crtcRead(addr);
        if (addr < 0xFE10) return this.acia.read(addr);
        return 0x00;
      case 0xFE40: return this.sysvia.read(addr & 15);
      case 0xFE60: return this.uservia.read(addr & 15);
      case 0xFE80: return this.fdc.read(addr);
      case 0xFEC0: return this.adcRead(addr);
      default: return 0xFE;
    }
  }

  bbcIoPeek(addr) {
    if (addr < 0xFE00) return 0xFF;
    switch (addr & 0xFFE0) {
      case 0xFE00:
        if (addr < 0xFE08) return this.video.crtcRead(addr);
        if (addr < 0xFE10) return this.acia.peek(addr);
        return 0x00;
      case 0xFE40: return this.sysvia.peek(addr & 15);
      case 0xFE60: return this.uservia.peek(addr & 15);
      case 0xFE80: return this.fdc.peek(addr);
      case 0xFEC0: return this.adcRead(addr);
      default: return 0xFE;
    }
  }

  bbcIoWrite(addr, v) {
    if (addr < 0xFE00) return;
    switch (addr & 0xFFE0) {
      case 0xFE00:
        if (addr < 0xFE08) this.video.crtcWrite(addr, v);
        else if (addr < 0xFE10) this.acia.write(addr, v);
        else if (addr < 0xFE18) this.serialWrite(v);
        break;
      case 0xFE20:
        if (addr < 0xFE30) this.video.ulaWrite(addr, v);
        else this.pageIn(v & 15);
        break;
      case 0xFE40: this.sysvia.write(addr & 15, v); break;
      case 0xFE60: this.uservia.write(addr & 15, v); break;
      case 0xFE80: this.fdc.write(addr, v); break;
      case 0xFEC0: if (!(addr & 3)) this.adcWrite(v); break;
      default: break;
    }
  }

  // The serial ULA: bit 7 the cassette motor, bit 6 RS423 (1) or the cassette (0).
  serialWrite(v) {
    this.serialUla = v;
    this.tape.setMotor((v & 0x80) !== 0);
  }

  // --- the BBC's ADC (uPD7002) and joystick ------------------------------------------------
  // Writing $FEC0 starts a conversion of channel (bits 0-1), 8-bit (4 ms) or
  // with bit 3 12-bit (10 ms); CB1 of the System VIA goes high while it
  // converts and low when done. $FEC0 reads the status (bits 0-1 the
  // channel, 3 the resolution, 4-5 the result's top bits, 6 not busy, 7 busy),
  // $FEC1 and $FEC2 the result's high and low bytes. As B-em's src/adc.c.

  adcWrite(v) {
    this.adcTime = v & 8 ? 20000 : 8000;
    this.adcStatus = (v & 0x0F) | 0x80;
    this.sysvia.setCB1(1);
  }

  adcDone() {
    const val = this.adcValue(this.adcStatus & 3);
    this.adcStatus = (this.adcStatus & 0x0F) | 0x40 | ((val & 0xC000) >> 10);
    this.adcHigh = val >> 8;
    this.adcLow = val & 0xFF;
    this.sysvia.setCB1(0);
  }

  // Channel 0 is the joystick's left and right (left 65520, right 0), channel
  // 1 up and down (up 65520, down 0); the second joystick (2 and 3) centred.
  adcValue(ch) {
    const j = this.joystick === 'none' ? 0 : this.joy;
    if (ch === 0) return j & JOY_LEFT ? 0xFFF0 : j & JOY_RIGHT ? 0 : 0x8000;
    if (ch === 1) return j & JOY_UP ? 0xFFF0 : j & JOY_DOWN ? 0 : 0x8000;
    return 0x8000;
  }

  adcRead(addr) {
    switch (addr & 3) {
      case 0: return this.adcStatus;
      case 1: return this.adcHigh;
      case 2: return this.adcLow;
      default: return 0x40;
    }
  }

  // --- Electron I/O ----------------------------------------------------------------------------

  elkIoRead(addr) {
    if (addr >= 0xFE00) return this.ula.read(addr);
    return this.elkFcRead(addr);
  }

  elkIoPeek(addr) {
    if (addr >= 0xFE00) return this.ula.peek(addr);
    return this.elkFcRead(addr);
  }

  // The Plus 1's ADC: writing $FC70 starts a conversion of channel (bits 0-1)
  // that ends a line later; $FC70 reads it (8 bits, left / up 255, right /
  // down 1, centre 128); $FC72 is the status: bit 6 low when the conversion is
  // done, bits 4 and 5 the fire buttons (low when pressed). As Elkulator's
  // src/adc.c. First Byte's interface: $FCC0, bits 0-4 up, down, left, right
  // and fire, low when pressed (Elkulator's src/firstbyte.c).
  elkFcRead(addr) {
    if (this.joystick === 'adc') {
      if (addr === 0xFC70) return this.plus1Data;
      if (addr === 0xFC72) return (this.plus1Status | 0x30) & (this.joy & JOY_FIRE ? ~0x10 : 0xFF);
    } else if (this.joystick === 'firstbyte' && addr === 0xFCC0) {
      return ~(this.joy & 0x1F) & 0xFF;
    }
    return 0xFF;
  }

  elkIoWrite(addr, v) {
    if (addr >= 0xFE00) {
      this.ula.write(addr, v);
      if ((addr & 15) === 5) this.elkPaging();
      return;
    }
    if (this.joystick === 'adc' && addr === 0xFC70) {
      const ch = v & 3, j = this.joy;
      let axis = 0;      // -128 left / up .. 127 right / down
      if (ch === 0) axis = j & JOY_LEFT ? -128 : j & JOY_RIGHT ? 127 : 0;
      else if (ch === 1) axis = j & JOY_UP ? -128 : j & JOY_DOWN ? 127 : 0;
      this.plus1Data = Math.max(-128, Math.min(127, -axis)) + 128;
      this.plus1Status |= 0x40;
      this.plus1Time = 128;
    }
  }

  elkPaging() {
    const u = this.ula;
    this.kbPaged = u.keyboardPaged;
    this.pageIn(u.extRom ? u.page : u.intRom);
  }

  // The Electron's keyboard: address line n low selects column n (0-13); bits 0-3 its rows.
  elkKeys(addr) {
    let v = 0;
    for (let c = 0; c < 14; c++) if (!(addr & (1 << c))) v |= this.elkCols[c];
    return v;
  }

  // --- sideways slots -----------------------------------------------------------------------

  pageIn(n) {
    if (n === this.romsel) return;
    const mem = this.mem;
    if (this.slotRam[this.romsel]) this.slots[this.romsel].set(mem.subarray(0x8000, 0xC000));
    mem.set(this.slots[n] || EMPTY, 0x8000);
    this.romsel = n;
  }

  // The slots that are sideways RAM, in ascending order.
  get swramSlots() {
    const out = [];
    for (let n = 0; n < 16; n++) if (this.slotRam[n]) out.push(n);
    return out;
  }

  // A slot's 16K as it is now (a RAM slot paged in is read from `mem`).
  slotBytes(n) {
    if (n === this.romsel) return this.mem.slice(0x8000, 0xC000);
    return (this.slots[n] || EMPTY).slice();
  }

  // Put bytes in sideways RAM slot `slot` (it becomes RAM if it wasn't).
  loadSwramBank(slot, bytes) {
    slot &= 15;
    if (this.slotRom[slot]) throw new Error(`AcornEmu: slot ${slot} holds a ROM`);
    if (!this.slotRam[slot]) { this.slotRam[slot] = 1; this.slots[slot] = new Uint8Array(0x4000); }
    const data = bytes.subarray(0, 0x4000);
    this.slots[slot].set(data);
    if (slot === this.romsel) this.mem.set(data, 0x8000);
  }

  // --- side-effect-free access (debugger, tests) ---------------------------------------------

  // Memory as the CPU sees it now (the paged slot, the MOS, I/O), without side effects.
  peek(addr) {
    addr &= 0xFFFF;
    if (addr >= 0xFC00 && addr < 0xFF00) return this.elk ? this.elkIoPeek(addr) : this.bbcIoPeek(addr);
    if (this.elk && this.kbPaged && addr >= 0x8000 && addr < 0xC000) return this.elkKeys(addr);
    return this.mem[addr];
  }

  // Write as the CPU would (RAM, sideways RAM, I/O; not ROM), taking no time.
  poke(addr, v) {
    addr &= 0xFFFF;
    v &= 0xFF;
    if (addr < 0x8000) this.mem[addr] = v;
    else if (addr < 0xC000) { if (this.slotRam[this.romsel] && !(this.elk && this.kbPaged)) this.mem[addr] = v; }
    else if (addr >= 0xFC00 && addr < 0xFF00) {
      if (this.elk) this.elkIoWrite(addr, v); else this.bbcIoWrite(addr, v);
    }
  }

  isRam(addr) { return addr < 0x8000 || (addr < 0xC000 && this.slotRam[this.romsel] === 1); }

  // --- control ------------------------------------------------------------------------------

  // Power on.
  hardReset() {
    const m = this.mem;
    m.fill(0);
    m.set(this.os, 0xC000);
    for (let n = 0; n < 16; n++) if (this.slotRam[n]) this.slots[n].fill(0);
    this.romsel = -1;
    this.kbPaged = false;
    this.pageIn(this.elk ? 10 : 15);
    this.cpu.irq = 0;
    this.cpu.nmiEdge = false;
    this.sound.reset(this.cycles);
    this.tape.setMotor(false);
    if (this.elk) {
      this.ula.reset();
      this.plus1Status = 0x7F;
      this.plus1Data = 128;
      this.plus1Time = 0;
    } else {
      this.latch = 0;
      this.sdb = 0xFF;
      this.scanCol = 0;
      this.serialUla = 0;
      this.adcStatus = 0x40;
      this.adcHigh = 0;
      this.adcLow = 0;
      this.adcTime = 0;
      this.video.reset();
      this.video.latch = this.latch;
      this.sysvia.reset();
      this.uservia.reset();
      this.acia.reset();
      this.fdc.reset();
    }
    this.resetTraps();
    this.typeQueue = [];
    this.typing = null;
    this.cpu.reset();
  }

  // BREAK: the CPU restarts, memory kept (and the System VIA, so the MOS
  // knows it was not a power on).
  reset() {
    if (!this.elk) {
      this.uservia.reset();
      this.fdc.reset();
    }
    this.cpu.irq &= this.elk ? 1 : IRQ_SYSVIA;
    this.cpu.nmiEdge = false;
    this.resetTraps();
    this.cpu.reset();
  }

  resetTraps() {
    this.readyHandlers = [];
    this.readyCount = 0;
    this.pendingInject = null;
    this.resumeRegs = null;
    this.autoQueue = [];
    this.inTrap = false;
  }

  endFrame(frameCycles) {
    this.frameDone = true;
    // (a short frame, as after a MODE change, does not shorten the time runFrame allows)
    if (frameCycles > 20000 && frameCycles < 80000) this.cyclesPerFrame = frameCycles;
    this.typeStep();
    if (this.timedKeys.length) {
      for (const t of this.timedKeys) if (--t.frames === 0) this.key(t.name, false);
      this.timedKeys = this.timedKeys.filter((t) => t.frames > 0);
    }
  }

  // Run until the frame ends (the CRTC's vertical total on the BBC, line 312
  // on the Electron), or two frames' time if there are no frames.
  runFrame() {
    this.frameDone = false;
    const limit = this.cycles + this.cyclesPerFrame * 2;
    const cpu = this.cpu;
    while (!this.frameDone && this.cycles < limit) cpu.step();
    this.frames++;
    this.sound.update(this.cycles);
  }

  // Run for a number of 2MHz cycles (tests, warp).
  runCycles(n) {
    const end = this.cycles + n;
    while (this.cycles < end) this.cpu.step();
    this.sound.update(this.cycles);
  }

  get busy() { return this.tape.running; }

  // --- keyboard and joystick ------------------------------------------------------------------

  // A key by its AcornEmu name (see keys.js and README, "Key names"); BREAK resets.
  key(name, down) {
    if (name === 'BREAK') { if (down) this.reset(); return; }
    const code = this.keys[name];
    if (code === undefined) return;
    if (down) this.keyCount[code]++;
    else if (this.keyCount[code] > 0) this.keyCount[code]--;
    const held = this.keyCount[code] > 0 ? 1 : 0;
    if (this.elk) {
      const col = code >> 2, bit = 1 << (code & 3);
      this.elkCols[col] = held ? this.elkCols[col] | bit : this.elkCols[col] & ~bit;
      return;
    }
    if (this.keyDown[code] === held) return;
    this.keyDown[code] = held;
    const row = code >> 4, col = code & 15;
    if (row > 0) this.colKeys[col] += held ? 1 : -1;
    this.updateKeyCA2();
  }

  releaseAllKeys() {
    this.keyCount.fill(0);
    this.keyDown.fill(0);
    this.colKeys.fill(0);
    this.elkCols.fill(0);
    if (!this.elk) this.updateKeyCA2();
  }

  hasKey(name) { return name === 'BREAK' || this.keys[name] !== undefined; }

  // BBC: a key by internal key number; row 0's columns 2-9 are the keyboard links.
  bbcKeyHeld(k) {
    const col = k & 15;
    if (k < 16 && col >= 2 && col <= 9) return (this.links >> (9 - col)) & 1;
    return this.keyDown[k] === 1;
  }

  // CA2 when the keyboard is read a column at a time (latch bit 3 low).
  updateKeyCA2() {
    if (this.latch & 8) return;
    this.sysvia.inputCA2(this.colKeys[this.sdb & 15] ? 1 : 0);
  }

  // Joystick bits: 1 up, 2 down, 4 left, 8 right, 16 fire. BBC: the
  // analogue port (ADC channels 0 and 1, fire on the System VIA's PB4);
  // Electron: the Plus 1's ADC or First Byte's interface. Opposite
  // directions cancel. `port` is accepted for C64Emu's interface and ignored.
  setJoystick(bits, port) { // eslint-disable-line no-unused-vars
    bits &= 0x1F;
    if ((bits & 3) === 3) bits &= ~3;
    if ((bits & 12) === 12) bits &= ~12;
    this.joy = bits;
  }

  // Type text through the keyboard (each key held 3 frames, then 2 frames
  // free). Letters are typed unshifted (capitals with CAPS LOCK on, as the
  // machines start); \n and \r are RETURN.
  typeText(text) {
    for (const ch of text) {
      const k = this.charKeys[ch];
      if (k) this.typeQueue.push(k);
    }
  }

  typeStep() {
    const t = this.typing;
    if (t) {
      if (--t.frames > 0) return;
      if (t.down) {
        this.key(t.key, false);
        if (t.shift) this.key('SHIFT', false);
        t.down = false;
        t.frames = TYPE_GAP;
        return;
      }
      this.typing = null;
    }
    if (!this.typeQueue.length) return;
    const [key, shift] = this.typeQueue.shift();
    if (shift) this.key('SHIFT', true);
    this.key(key, true);
    this.typing = { key, shift, down: true, frames: TYPE_HOLD };
  }

  get typingDone() { return !this.typing && !this.typeQueue.length; }

  // Stop typing: the key being typed let go, the rest forgotten.
  cancelTyping() {
    const t = this.typing;
    if (t && t.down) {
      this.key(t.key, false);
      if (t.shift) this.key('SHIFT', false);
    }
    this.typing = null;
    this.typeQueue = [];
  }

  // Hold a key for a number of frames.
  holdKey(name, frames) {
    this.key(name, true);
    this.timedKeys.push({ name, frames });
  }

  // fn(machine) runs once, when the machine is next ready: BASIC waiting at
  // its prompt (with the ROMs), the stub MOS in its idle loop (without).
  onReady(fn) { this.readyHandlers.push(fn); }

  // --- traps ----------------------------------------------------------------------------------

  trap(pc) {
    const s = this.stub;
    if (s) {
      if (pc === s.idle) return this.atReady();
      if (pc === s.osfile) return this.hleOsfile();
      if (pc === s.oscli) return this.hleOscli();
      if (pc === s.autorun) return this.autoRunNext();
      return false;
    }
    if (pc === READY_ROM) {
      const r = this.resumeRegs;
      if (r && this.cpu.s === r.s) {
        // back from a program put in by injectProgram: BASIC's OSWORD 0 carries on
        this.cpu.a = r.a; this.cpu.x = r.x; this.cpu.y = r.y;
        this.resumeRegs = null;
        return false;
      }
      if (this.cpu.a === 0) return this.atReady();
    }
    return false;
  }

  atReady() {
    this.readyCount++;
    if (this.readyHandlers.length) {
      const handlers = this.readyHandlers;
      this.readyHandlers = [];
      this.inTrap = true;
      try { for (const h of handlers) h(this); } finally { this.inTrap = false; }
    }
    if (this.pendingInject) return this.startInjected();
    if (this.stub && this.autoQueue.length) { this.cpu.pc = this.stub.autorun; return true; }
    return false;
  }

  push(v) {
    const cpu = this.cpu;
    this.mem[0x100 | cpu.s] = v & 0xFF;
    cpu.s = (cpu.s - 1) & 0xFF;
  }

  // As JSR: the return address (less one) on the stack.
  pushReturn(addr) {
    this.push((addr - 1) >> 8);
    this.push(addr - 1);
  }

  startInjected() {
    const { bytes, load, exec } = this.pendingInject;
    this.pendingInject = null;
    for (let i = 0; i < bytes.length; i++) this.poke(load + i, bytes[i]);
    const cpu = this.cpu;
    if (this.stub) {
      this.pushReturn(this.stub.idle);
    } else {
      this.resumeRegs = { a: cpu.a, x: cpu.x, y: cpu.y, s: cpu.s };
      this.pushReturn(READY_ROM);
    }
    cpu.pc = exec;
    return true;
  }

  // --- media ----------------------------------------------------------------------------------

  // Put a program in memory at loadAddr and start it at execAddr, as *RUN
  // does, on a machine as the MOS leaves it after a reset: without the ROMs,
  // from the stub's idle loop (a program that returns goes back to it); with
  // the ROMs, from BASIC's prompt (one that returns goes back to BASIC). Runs
  // the machine until then (from power on, a few frames without the ROMs,
  // about 1.5 s of the machine's time with them). Called in an onReady
  // handler, the program starts as that handler returns.
  injectProgram(bytes, loadAddr, execAddr = loadAddr) {
    this.pendingInject = { bytes: Uint8Array.from(bytes), load: loadAddr & 0xFFFF, exec: execAddr & 0xFFFF };
    if (this.inTrap) return;
    // with the ROMs and BASIC already waiting for a line, RETURN brings it back to its prompt
    if (!this.stub && this.readyCount > 0) this.typeText('\r');
    const limit = this.cycles + this.cyclesPerFrame * 600;
    while (this.pendingInject && this.cycles < limit) this.cpu.step();
    if (this.pendingInject) {
      // never ready (a program has the machine): start it where the machine is
      const p = this.pendingInject;
      this.pendingInject = null;
      for (let i = 0; i < p.bytes.length; i++) this.poke(p.load + i, p.bytes[i]);
      this.cpu.pc = p.exec;
    }
  }

  // Put an .ssd (sides 1) or .dsd (sides 2) in drive 0 (the BBC's 8271 with
  // DFS 1.20, or the stub MOS's OSFILE / OSCLI).
  insertDisc(bytes, sides) {
    if (sides === undefined) sides = bytes.length > 80 * 2560 ? 2 : 1;
    this.disc = new Disc(bytes, sides);
    if (this.fdc) this.fdc.disc = this.disc;
  }

  ejectDisc() {
    this.disc = null;
    if (this.fdc) this.fdc.disc = null;
  }

  // Put a .uef in the cassette player (rewound).
  insertTape(bytes) {
    this.tapeBytes = Uint8Array.from(bytes);
    this.tape.insert(this.tapeBytes);
    this.tapeList = tapeFiles(parseUef(this.tapeBytes));
    this.tapePos = 0;
  }

  ejectTape() {
    this.tapeBytes = null;
    this.tape.eject();
    this.tapeList = [];
    this.tapePos = 0;
  }

  // A file from the disc or tape put in: { name, load, exec, data } or null.
  // On a tape, "" is the next file and a name is looked for from where the tape is.
  findFile(name) {
    if (this.disc) {
      const f = this.disc.readFile(name);
      if (f) return { name: f.name, load: f.load, exec: f.exec, data: f.data };
    }
    const list = this.tapeList;
    if (!list.length) return null;
    const want = name ? splitName(name).name : '';
    for (let i = 0; i < list.length; i++) {
      const k = (this.tapePos + i) % list.length;
      if (!want || list[k].name.toUpperCase() === want) {
        this.tapePos = k + 1;
        return list[k];
      }
    }
    return null;
  }

  // Load a file's bytes at `addr` (its own load address if undefined).
  loadFile(f, addr) {
    const at = (addr === undefined ? f.load : addr) & 0xFFFF;
    for (let i = 0; i < f.data.length; i++) this.poke(at + i, f.data[i]);
    return at;
  }

  // Start a disc or tape as the machine would:
  //   with the ROMs: a disc boots with SHIFT held through a power on (DFS
  //   runs its !BOOT); a tape is CHAIN""ed at BASIC's prompt (after *TAPE
  //   when the BBC has a DFS). An Electron (no DFS) runs a disc's files as
  //   a tape of them in disc order: CHAIN "name" from its !BOOT.
  //   without: the stub MOS runs the files: the !BOOT's CHAIN "LOADER" (the
  //   LOADER's star commands in order) or *RUN lines; on a tape the first
  //   file (its star commands if it is a BASIC LOADER, else the file itself).
  // name: the file's name (for its type); otherwise found from the bytes.
  autoRun(bytes, name = '') {
    let type = detectType(name || 'x', bytes);
    if (type !== 'uef' && type !== 'dsd') type = 'ssd';
    if (type === 'uef') { this.ejectDisc(); this.insertTape(bytes); } else { this.ejectTape(); this.insertDisc(bytes, type === 'dsd' ? 2 : 1); }
    this.releaseAllKeys();
    if (this.hasRoms) {
      if (type !== 'uef' && this.roms.dfs) {
        this.hardReset();
        this.holdKey('SHIFT', 60);
        return;
      }
      if (type !== 'uef') {
        // no DFS: the disc's files become a tape
        const cat = this.disc.catalogue(0);
        const files = cat.files.slice().sort((a, b) => a.start - b.start)
          .filter((f) => !(f.dir === '$' && f.name === '!BOOT'))
          .map((f) => { const r = this.disc.readFile(f); return { name: f.name, load: f.load, exec: f.exec, data: r.data }; });
        const boot = this.disc.readFile('!BOOT');
        let first = files.length ? files[0].name : '';
        if (boot) for (const l of textLines(boot.data)) { const c = chainTarget(l); if (c) { first = splitName(c).name; break; } }
        this.ejectDisc();
        this.insertTape(makeUef(files));
        this.hardReset();
        this.onReady((m) => m.typeText(`CHAIN "${first}"\r`));
        return;
      }
      this.hardReset();
      this.onReady((m) => m.typeText(!this.elk && this.roms.dfs ? '*TAPE\rCHAIN""\r' : 'CHAIN""\r'));
      return;
    }
    this.hardReset();
    this.autoQueue = this.bootCommands(type);
  }

  // The file names the stub MOS runs for a disc's !BOOT or a tape's first file.
  bootCommands(type) {
    const out = [];
    const fromLoader = (data) => { for (const c of starCommands(data)) { const t = runTarget(c); if (t) out.push(t); } };
    if (type === 'uef') {
      const first = this.tapeList[0];
      if (!first) return out;
      if (basicLines(first.data).length) { this.tapePos = 1; fromLoader(first.data); } else out.push(first.name);
      return out;
    }
    const boot = this.disc.readFile('!BOOT');
    if (boot) {
      for (const line of textLines(boot.data)) {
        const chain = chainTarget(line);
        if (chain) {
          const f = this.disc.readFile(chain);
          if (f) fromLoader(f.data); else this.messages.push(`AcornEmu: ${chain} is not on the disc`);
          continue;
        }
        const t = runTarget(line.replace(/^\*/, ''));
        if (t && line.trim().startsWith('*')) out.push(t);
      }
    } else {
      const files = this.disc.catalogue(0).files.slice().sort((a, b) => a.start - b.start);
      if (files.length) out.push(`${files[0].dir}.${files[0].name}`);
    }
    return out;
  }

  // The stub's auto-run point: *RUN the next file of the queue; it comes back here when it returns.
  autoRunNext() {
    const s = this.stub;
    while (this.autoQueue.length) {
      const name = this.autoQueue.shift();
      const f = this.findFile(name);
      if (!f) { this.messages.push(`AcornEmu: ${name} not found`); continue; }
      this.loadFile(f);
      this.pushReturn(s.autorun);
      this.cpu.pc = f.exec & 0xFFFF;
      return true;
    }
    this.cpu.pc = s.idle;
    return true;
  }

  // The stub's OSFILE: A = $FF loads the file named at (block) to the block's
  // load address (block+6 = 0) or its own, and fills in the block; A = 1 when
  // found, 0 when not. Other calls do nothing.
  hleOsfile() {
    const cpu = this.cpu;
    if (cpu.a !== 0xFF) return false;
    const b = cpu.x | (cpu.y << 8);
    const name = this.readString(this.mem[b] | (this.mem[(b + 1) & 0xFFFF] << 8));
    const f = this.findFile(name);
    if (!f) { cpu.a = 0; this.messages.push(`AcornEmu: OSFILE ${name} not found`); return false; }
    const given = this.mem[(b + 2) & 0xFFFF] | (this.mem[(b + 3) & 0xFFFF] << 8);
    this.loadFile(f, this.mem[(b + 6) & 0xFFFF] === 0 ? given : undefined);
    const put = (o, v) => { for (let i = 0; i < 4; i++) this.mem[(b + o + i) & 0xFFFF] = (v >>> (8 * i)) & 0xFF; };
    put(2, f.load); put(6, f.exec); put(10, f.data.length); put(14, 0);
    cpu.a = 1;
    return false;
  }

  // The stub's OSCLI: "RUN name", "/name" or "name" loads the file and jumps
  // to it (it returns to the caller); other commands do nothing.
  hleOscli() {
    const cpu = this.cpu;
    const cmd = this.readString(cpu.x | (cpu.y << 8));
    const t = runTarget(cmd);
    if (!t) return false;
    const f = this.findFile(t);
    if (!f) { this.messages.push(`AcornEmu: *${cmd} not found`); return false; }
    this.loadFile(f);
    cpu.pc = f.exec & 0xFFFF;
    return true;
  }

  // A string in memory ended by CR (or 0).
  readString(addr) {
    let s = '';
    for (let i = 0; i < 255; i++) {
      const c = this.mem[(addr + i) & 0xFFFF];
      if (c === 13 || c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.trim();
  }

  // --- the picture ------------------------------------------------------------------------------

  get fb() { return this.video.fb; }

  // The rectangle of the frame buffer that showed the screen last frame.
  get display() { return this.video.lastDisplay; }

  // A frame buffer pixel's physical colour (0-7).
  pixel(x, y) { return this.video.fb[y * FB_W + x]; }

  // The frame buffer as RGBA: { width: 800, height: 288, data } (see README, "Screenshots").
  screenshot() {
    const fb = this.video.fb;
    const data = new Uint8ClampedArray(FB_W * FB_H * 4);
    for (let i = 0, o = 0; i < fb.length; i++, o += 4) {
      const c = PALETTE[fb[i] & 7];
      data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
    }
    return { width: FB_W, height: FB_H, data };
  }

  // --- save states ----------------------------------------------------------------------------
  // Taken between frames. Keys and the joystick held on the host are not part of the state.

  saveState() {
    if (this.slotRam[this.romsel]) this.slots[this.romsel].set(this.mem.subarray(0x8000, 0xC000));
    const ram = {};
    for (let n = 0; n < 16; n++) if (this.slotRam[n]) ram[n] = this.slots[n].slice();
    const skip = ['keyCount', 'keyDown', 'colKeys', 'elkCols', 'joy', 'typeQueue', 'typing', 'timedKeys', 'readyHandlers',
      'frameDone', 'os', 'slots', 'slotRom', 'stub', 'tapeList', 'tapeBytes', 'messages', 'pendingInject', 'resumeRegs',
      'autoQueue', 'inTrap', 'hasRoms', 'elk', 'model', 'joystick', 'links'];
    const s = {
      version: STATE_VERSION,
      model: this.model,
      hasRoms: this.hasRoms,
      machine: saveFields(this, skip),
      slotRam: ram,
      cpu: saveFields(this.cpu, ['trapFlags']),
      sound: saveFields(this.sound, ['out', 'outLen', 'enabled', 'sampleRate', 'cps', 'hpPole', 'volume']),
      tape: { bytes: this.tapeBytes, ...saveFields(this.tape, ['events', 'fast']) },
      tapePos: this.tapePos,
      disc: this.disc ? { data: this.disc.data.slice(), sides: this.disc.sides } : null,
    };
    if (this.elk) {
      s.ula = saveFields(this.ula, ['fb', 'width', 'height']);
    } else {
      s.video = saveFields(this.video, ['fb', 'width', 'height', 'font']);
      s.sysvia = saveFields(this.sysvia);
      s.uservia = saveFields(this.uservia);
      s.acia = saveFields(this.acia);
      s.fdc = saveFields(this.fdc, ['disc']);
    }
    return s;
  }

  // Restore onto a machine of the same model (and ROMs or not).
  loadState(s) {
    if (s.version !== STATE_VERSION || s.model !== this.model || s.hasRoms !== this.hasRoms) throw new Error('Incompatible save state');
    loadFields(this, s.machine);
    for (const [n, data] of Object.entries(s.slotRam)) {
      this.slotRam[n] = 1;
      if (!this.slots[n] || this.slotRom[n]) this.slots[n] = new Uint8Array(0x4000);
      this.slots[n].set(data);
    }
    loadFields(this.cpu, s.cpu);
    loadFields(this.sound, s.sound);
    this.sound.outLen = 0;
    if (s.tape.bytes) {
      this.insertTape(s.tape.bytes);
      const { bytes, ...rest } = s.tape; // eslint-disable-line no-unused-vars
      loadFields(this.tape, rest);
      this.tapePos = s.tapePos;
    } else this.ejectTape();
    if (s.disc) this.insertDisc(s.disc.data, s.disc.sides); else this.ejectDisc();
    if (this.elk) {
      loadFields(this.ula, s.ula);
    } else {
      loadFields(this.video, s.video);
      loadFields(this.sysvia, s.sysvia);
      loadFields(this.uservia, s.uservia);
      loadFields(this.acia, s.acia);
      loadFields(this.fdc, s.fdc);
    }
    this.releaseAllKeys();
    this.setJoystick(0);
    this.typeQueue = [];
    this.typing = null;
    this.timedKeys = [];
    this.readyHandlers = [];
    this.pendingInject = null;
  }
}

function rom16(bytes) {
  const r = new Uint8Array(0x4000);
  r.set(bytes.subarray(0, 0x4000));
  // an 8K ROM appears twice
  if (bytes.length <= 0x2000) r.set(bytes.subarray(0, 0x2000), 0x2000);
  return r;
}
