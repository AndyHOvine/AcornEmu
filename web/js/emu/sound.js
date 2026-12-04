// Sound: the BBC Micro's SN76489 and the Electron's one-bit ULA sound.
//
// Both follow the machine's 2MHz cycle count: a register write first makes
// the samples up to its cycle (update), then changes the chip. Samples are
// mono, averaged over each output sample, with a gentle high-pass taking
// away the steady level as the machines' speaker coupling does. The
// interface is PetEmu's: update(cycle) at the end of each frame, take() for
// the samples, setSampleRate, setRateTrim and enabled.

const CLOCK = 2000000;

class SoundOut {
  constructor(sampleRate) {
    this.out = new Float32Array(4096);
    this.outLen = 0;
    this.enabled = true;
    this.volume = 0.5;
    this.setSampleRate(sampleRate);
    this.hpIn = 0;
    this.hpOut = 0;
  }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.cps = CLOCK / rate;
    this.hpPole = Math.exp((-2 * Math.PI * 20) / rate);
  }

  // Run a little faster or slower to keep the browser's buffer level.
  setRateTrim(factor) {
    this.cps = (CLOCK / this.sampleRate) * factor;
  }

  emit(v) {
    const y = v - this.hpIn + this.hpPole * this.hpOut;
    this.hpIn = v;
    this.hpOut = y;
    if (this.outLen === this.out.length) {
      const bigger = new Float32Array(this.out.length * 2);
      bigger.set(this.out);
      this.out = bigger;
    }
    const o = y * this.volume;
    this.out[this.outLen++] = o < -1 ? -1 : o > 1 ? 1 : o;
  }

  // The samples made since the last take (valid until the next update).
  take() {
    const v = this.out.subarray(0, this.outLen);
    this.outLen = 0;
    return v;
  }
}

// The SN76489 as the BBC Micro has it: a 4 MHz clock, divided by 16 inside
// the chip, so its counters step at 250 kHz (every 8 machine cycles). A tone
// channel's output flips each time its 10-bit counter runs out: the
// frequency is 4 MHz / (32 x N). The noise channel shifts a 15-bit register
// (feedback from bits 0 and 1 for white noise, bit 0 alone for periodic) at
// 4 MHz / 512, / 1024, / 2048, or at tone 3's rate. Volume is 2 dB a step,
// 15 silent. Writes come through the slow data bus (see acorn.js).
const SN_VOLUME = new Float32Array(16);
for (let i = 0; i < 15; i++) SN_VOLUME[i] = Math.pow(10, (-2 * i) / 20) * 0.25;

export class Sn76489 extends SoundOut {
  constructor(sampleRate = 48000) {
    super(sampleRate);
    this.reg = new Uint16Array(8);       // tone 1-3 period, volume; noise control, volume
    this.count = new Int32Array(4);
    this.flip = new Uint8Array(4);
    this.reset(0);
  }

  reset(cycle) {
    this.reg.fill(0);
    for (let c = 0; c < 4; c++) this.reg[c * 2 + 1] = 15;
    this.count.fill(0);
    this.flip.fill(1);
    this.latched = 0;
    this.lfsr = 0x4000;
    this.last = cycle;
    this.sub = 0;           // machine cycles into the current 250 kHz step
    this.sum = 0;
    this.filled = 0;
    this.outLen = 0;
  }

  // A byte written to the chip at `cycle`.
  write(v, cycle) {
    this.update(cycle);
    if (v & 0x80) {
      this.latched = (v >> 4) & 7;
      const r = this.latched;
      if (r & 1) this.reg[r] = v & 15;
      else if (r === 6) { this.reg[6] = v & 7; this.lfsr = 0x4000; }
      else this.reg[r] = (this.reg[r] & 0x3F0) | (v & 15);
    } else {
      const r = this.latched;
      if (r & 1) this.reg[r] = v & 15;
      else if (r === 6) { this.reg[6] = v & 7; this.lfsr = 0x4000; }
      else this.reg[r] = (this.reg[r] & 15) | ((v & 0x3F) << 4);
    }
  }

  // Channel c's frequency in Hz (tones 0-2), for tests.
  toneHz(c) {
    const n = this.reg[c * 2] || 1024;
    return 4000000 / (32 * n);
  }

  attenuation(c) { return this.reg[c * 2 + 1]; }

  // One 250 kHz step.
  step() {
    for (let c = 0; c < 3; c++) {
      if (--this.count[c] <= 0) {
        this.count[c] = this.reg[c * 2] || 1024;
        this.flip[c] ^= 1;
      }
    }
    if (--this.count[3] <= 0) {
      const rate = this.reg[6] & 3;
      this.count[3] = rate === 3 ? this.reg[4] || 1024 : 16 << rate;
      this.flip[3] ^= 1;
      if (this.flip[3]) {
        const fb = this.reg[6] & 4 ? (this.lfsr ^ (this.lfsr >> 1)) & 1 : this.lfsr & 1;
        this.lfsr = (this.lfsr >> 1) | (fb << 14);
      }
    }
  }

  level() {
    let v = 0;
    for (let c = 0; c < 3; c++) {
      // a period of 0 or 1 holds the output high (sample playback)
      const high = this.reg[c * 2] <= 1 ? 1 : this.flip[c];
      v += high ? SN_VOLUME[this.reg[c * 2 + 1]] : -SN_VOLUME[this.reg[c * 2 + 1]];
    }
    v += this.lfsr & 1 ? SN_VOLUME[this.reg[7]] : -SN_VOLUME[this.reg[7]];
    return v;
  }

  update(cycle) {
    let delta = cycle - this.last;
    this.last = cycle;
    if (delta <= 0) return;
    const cps = this.cps, on = this.enabled;
    while (delta > 0) {
      // the cycles until the next chip step or the end of the output sample
      const toStep = 8 - this.sub;
      const toSample = cps - this.filled;
      const n = Math.min(toStep, toSample, delta);
      if (on) this.sum += this.level() * n;
      this.sub += n;
      this.filled += n;
      delta -= n;
      if (this.sub >= 8) { this.sub = 0; this.step(); }
      if (this.filled >= cps - 1e-9) {
        if (on) this.emit(this.sum / cps);
        this.sum = 0;
        this.filled = 0;
      }
    }
  }
}

// The Electron's sound: a square wave from the ULA's counter, on while
// $FE07's bits 1-2 are 01, its frequency set by $FE06 (S): 1 MHz / (32 x (S + 1)).
// The Electron Advanced User Guide gives 1 MHz / (16 x (S + 1)), which is
// the rate the output flips; measured on real Electrons (vgm2electron's
// notes) the tone is half that, as the FPGA ULA's counter also gives.
export class ElectronSound extends SoundOut {
  constructor(sampleRate = 48000) {
    super(sampleRate);
    this.reset(0);
  }

  reset(cycle) {
    this.divider = 0;
    this.on = false;
    this.flip = 0;
    this.count = 0;
    this.last = cycle;
    this.sum = 0;
    this.filled = 0;
    this.outLen = 0;
  }

  // the 2MHz cycles between flips
  get half() { return 32 * (this.divider + 1); }

  toneHz() { return 1000000 / (32 * (this.divider + 1)); }

  setDivider(v, cycle) { this.update(cycle); this.divider = v; }

  setOn(on, cycle) { this.update(cycle); this.on = on; }

  update(cycle) {
    let delta = cycle - this.last;
    this.last = cycle;
    if (delta <= 0) return;
    const cps = this.cps;
    while (delta > 0) {
      const toFlip = this.half - this.count;
      const toSample = cps - this.filled;
      const n = Math.min(toFlip, toSample, delta);
      if (this.enabled && this.on) this.sum += (this.flip ? 0.3 : -0.3) * n;
      this.count += n;
      this.filled += n;
      delta -= n;
      if (this.count >= this.half) { this.count = 0; this.flip ^= 1; }
      if (this.filled >= cps - 1e-9) {
        if (this.enabled) this.emit(this.sum / cps);
        this.sum = 0;
        this.filled = 0;
      }
    }
  }
}
