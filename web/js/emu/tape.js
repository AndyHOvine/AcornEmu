// The cassette: a UEF played into the machine's cassette interface.
//
// BBC Micro: the serial ULA ($FE10, write only: bit 7 the motor relay, bit 6
// RS423 (1) or cassette (0), bits 0-5 the baud rates) and the 6850 ACIA
// ($FE08 control / status, $FE09 data). A carrier tone sets the ACIA's DCD
// status bit (with its interrupt); each byte off the tape lands in the
// receive register with RDRF and an interrupt when the ACIA's receive
// interrupt is on (control bit 7). As B-em's src/acia.c and src/uef.c.
//
// Electron: the ULA ($FE07 bit 6 the motor, bits 1-2 00 for cassette in): a
// carrier tone raises the high tone interrupt (status bit 6), a byte puts the
// byte in $FE04 and raises receive full (bit 4) and ends the high tone, as
// Elkulator's src/ula.c.
//
// The tape runs while the motor is on, a byte or a byte's time of tone or gap
// at a time. At the normal speed a byte takes 8.33 ms (1200 baud, 10 bits); at
// the fast speed (the default) bytes come every 1 ms and tones and gaps are cut
// to a few bytes' time, which the MOS's tape reading doesn't mind.

import { parseUef, tapeEvents } from './media.js';

const REAL_BYTE = Math.round(2000000 / 120);
const FAST_BYTE = 4000;
// an Electron in MODEs 0-3, whose CPU waits through each line of the picture for its RAM: the
// MOS needs longer for each byte, so the fast speed is slower there (still twice the real one)
const FAST_BYTE_SLOWED = 8000;
const FAST_TONE = 12;          // the most byte times of tone at the fast speed
const FAST_GAP = 2;

// --- the BBC's 6850 ACIA ---------------------------------------------------------

const RDRF = 0x01, TDRE = 0x02, DCD = 0x04, CTS = 0x08, IRQ = 0x80;

export class Acia6850 {
  constructor() {
    this.onIrq = () => {};
    this.reset();
  }

  reset() {
    this.control = 0;
    this.status = TDRE;
    this.rx = 0;
    this.irqOut = false;
  }

  updateIrq() {
    const on = ((this.status & IRQ) && (this.control & 0x80)) || ((this.status & TDRE) && (this.control & 0x60) === 0x20);
    if (!!on !== this.irqOut) { this.irqOut = !!on; this.onIrq(this.irqOut); }
  }

  read(addr) {
    if (addr & 1) {
      this.status &= ~(IRQ | RDRF);
      this.updateIrq();
      return this.rx;
    }
    return this.peek(addr);
  }

  peek(addr) {
    if (addr & 1) return this.rx;
    return (this.status & ~IRQ) | (this.irqOut ? IRQ : 0);
  }

  write(addr, v) {
    if (addr & 1) {
      // nothing is sent anywhere: the byte goes at once
      this.status |= TDRE;
    } else {
      this.control = v;
      if ((v & 3) === 3) this.status = (this.status & (CTS | DCD)) | TDRE;
    }
    this.updateIrq();
  }

  dcdHigh() {
    if (this.status & DCD) return;
    this.status |= DCD | IRQ;
    this.updateIrq();
  }

  dcdLow() {
    if (!(this.status & DCD)) return;
    this.status &= ~DCD;
    this.updateIrq();
  }

  receive(v) {
    this.rx = v;
    this.status |= RDRF | IRQ;
    this.updateIrq();
  }
}

// --- the tape ------------------------------------------------------------------------

export class Tape {
  // sink: { tone(), byte(v), gap() } (the machine's cassette interface)
  constructor(sink) {
    this.sink = sink;
    this.fast = true;
    this.events = [];
    this.eject();
  }

  eject() {
    this.events = [];
    this.pos = 0;
    this.left = 0;           // byte times left of the current tone or gap
    this.time = 0;           // 2MHz cycles to the next byte time
    this.motor = false;
    this.inTone = false;
  }

  insert(uefBytes) {
    this.eject();
    this.events = tapeEvents(parseUef(uefBytes));
  }

  get loaded() { return this.events.length > 0; }

  get running() { return this.motor && this.pos < this.events.length; }

  get byteTime() { return this.fast ? (this.slowed ? FAST_BYTE_SLOWED : FAST_BYTE) : REAL_BYTE; }

  rewind() { this.pos = 0; this.left = 0; this.inTone = false; }

  setMotor(on) {
    this.motor = !!on;
    if (this.motor && this.time <= 0) this.time = this.byteTime;
  }

  // One byte time has passed (called by the machine when `time` runs out).
  next() {
    this.time = this.byteTime;
    if (this.left > 0) {
      this.left--;
      if (this.inTone) this.sink.tone();
      return;
    }
    if (this.pos >= this.events.length) return;
    const e = this.events[this.pos++];
    if (e.t === 'byte') {
      this.inTone = false;
      this.sink.byte(e.v);
    } else if (e.t === 'tone') {
      this.inTone = true;
      this.left = (this.fast ? Math.min(e.n, FAST_TONE) : e.n) - 1;
      this.sink.tone();
    } else {
      this.inTone = false;
      this.left = (this.fast ? Math.min(e.n, FAST_GAP) : e.n) - 1;
      this.sink.gap();
    }
  }
}
