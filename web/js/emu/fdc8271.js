// The BBC Micro's Intel 8271 floppy disc controller, at $FE80-$FE9F, as far as
// Acorn's DFS 1.20 uses it: registers $FE80 command (write) / status (read),
// $FE81 parameter (write) / result (read), $FE82 reset, $FE84 data. The DFS
// moves each byte in its NMI routine at $0D00: the 8271 raises its interrupt
// bit (NMI) with "non-DMA data request" for every byte, and again with a
// result at the end of a command.
//
// Commands: read and write data (single 128-byte sector and multi-sector,
// deleted data treated as ordinary), verify, read ID, format, seek, specify,
// drive status, read and write special registers (the track registers and the
// drive control output: bits 6-7 select drive 0 or 1, bit 5 the side). Drive
// 0 is the disc put in; its second side (a .dsd) is DFS drive 2. A byte takes
// 64 us (the 8271's 125 kbit/s); seeks take no time of their own.
// As B-em's src/i8271.c and the 8271 data sheet.

const BUSY = 0x80, CMD_FULL = 0x40, PARAM_FULL = 0x20, RESULT_FULL = 0x10, INT = 0x08, NON_DMA = 0x04; // eslint-disable-line no-unused-vars

const BYTE_TIME = 128;
const START_TIME = 400;

// parameters each command takes
const PARAMS = {
  0x00: 5, 0x04: 5, 0x0A: 2, 0x0B: 3, 0x0E: 2, 0x0F: 3, 0x12: 2, 0x13: 3, 0x16: 2, 0x17: 3, 0x1B: 3, 0x1E: 2, 0x1F: 3,
  0x23: 5, 0x29: 1, 0x2C: 0, 0x35: 4, 0x3A: 2, 0x3D: 1,
};

export class Fdc8271 {
  constructor(machine) {
    this.m = machine;
    this.disc = null;           // a media.js Disc in drive 0
    this.reset();
  }

  reset() {
    this.status = 0;
    this.result = 0;
    this.data = 0;
    this.command = 0xFF;
    this.params = new Uint8Array(5);
    this.paramCount = 0;
    this.paramsWanted = 0;
    this.drvout = 0;
    this.track = new Uint8Array(2);
    this.time = 0;              // 2MHz cycles to the next step (counted down by the machine)
    this.phase = 0;
    this.buf = null;
    this.bufPos = 0;
    this.sector = 0;
    this.sectorsLeft = 0;
    this.size = 256;
    this.nmiLevel = false;
  }

  get drive() { return this.drvout & 0x80 ? 1 : 0; }
  get side() { return this.drvout & 0x20 ? 1 : 0; }

  updateNmi() {
    const on = (this.status & INT) !== 0;
    if (on && !this.nmiLevel) this.m.cpu.triggerNmi();
    this.nmiLevel = on;
  }

  finish(result) {
    this.result = result;
    this.status = RESULT_FULL | INT;
    this.time = 0;
    this.updateNmi();
  }

  read(addr) {
    switch (addr & 7) {
      case 0: return this.status;
      case 1:
        this.status &= ~(RESULT_FULL | INT);
        this.updateNmi();
        return this.result;
      case 4:
        this.status &= ~(INT | NON_DMA);
        this.updateNmi();
        return this.data;
      default: return 0;
    }
  }

  peek(addr) {
    switch (addr & 7) {
      case 0: return this.status;
      case 1: return this.result;
      case 4: return this.data;
      default: return 0;
    }
  }

  write(addr, v) {
    switch (addr & 7) {
      case 0: {
        if (this.status & BUSY) return;
        let cmd = v & 0x3F;
        if (cmd === 0x17) cmd = 0x13;
        if (cmd === 0x16) cmd = 0x12;
        this.command = cmd;
        if (cmd < 0x2C) this.drvout = (this.drvout & ~0xC0) | (v & 0xC0);
        this.paramCount = 0;
        this.paramsWanted = PARAMS[cmd];
        this.status = BUSY;
        if (this.paramsWanted === undefined) { this.finish(0x18); return; }
        if (this.paramsWanted === 0) this.execute();
        break;
      }
      case 1:
        if (this.paramCount < 5) this.params[this.paramCount++] = v;
        if (this.paramCount === this.paramsWanted) this.execute();
        break;
      case 2:
        if (v & 1) this.reset();
        break;
      case 4:
        this.data = v;
        this.status &= ~(INT | NON_DMA);
        this.updateNmi();
        if (this.phase === 2) {
          this.buf[this.bufPos++] = v;
          this.time = BYTE_TIME;
        }
        break;
      default:
        break;
    }
  }

  ready() { return this.drive === 0 && this.disc !== null; }

  execute() {
    const p = this.params, cmd = this.command;
    switch (cmd) {
      case 0x2C: {   // drive status
        let r = 0x80;
        if (this.drvout & 0x80) r |= 0x40;
        if (this.disc && this.disc.writeProtect) r |= 0x08;
        if (this.drvout & 0x40) r |= 0x04;
        if (this.track[this.drive] === 0) r |= 0x02;
        this.result = r;
        this.status = RESULT_FULL;
        return;
      }
      case 0x35:     // specify
        this.status = 0;
        return;
      case 0x3A:     // write special register
        this.status = 0;
        if (p[0] === 0x12) this.track[0] = p[1];
        else if (p[0] === 0x1A) this.track[1] = p[1];
        else if (p[0] === 0x23) this.drvout = p[1];
        return;
      case 0x3D: {   // read special register
        let r = 0;
        if (p[0] === 0x12) r = this.track[0];
        else if (p[0] === 0x1A) r = this.track[1];
        else if (p[0] === 0x23) r = this.drvout;
        this.result = r;
        this.status = RESULT_FULL;
        return;
      }
      default:
        break;
    }
    // commands that take time
    this.phase = 0;
    this.time = START_TIME;
  }

  // the sector count and size from a multi-sector command's third parameter
  multi() {
    const p = this.params;
    const one = this.command === 0x0A || this.command === 0x0E || this.command === 0x12 || this.command === 0x1E;
    return one ? { count: 1, size: 128 } : { count: p[2] & 31, size: 128 << ((p[2] >> 5) & 7) };
  }

  // The bytes of `count` sectors from `sector` on the current track and side (null: not found).
  sectors(track, sector, count, size) {
    const d = this.disc;
    if (!d) return null;
    const total = count * size;
    const out = new Uint8Array(total);
    for (let i = 0; i < total; i += 256) {
      const s = d.sector(this.side, track, sector + (i >> 8));
      if (!s) return null;
      out.set(s.subarray(0, Math.min(256, total - i)), i);
    }
    return out;
  }

  writeSectors(track, sector, bytes) {
    const d = this.disc;
    for (let i = 0; i < bytes.length; i += 256) {
      const s = d.sector(this.side, track, sector + (i >> 8));
      if (s) s.set(bytes.subarray(i, Math.min(bytes.length, i + 256)));
    }
    d.changed = true;
  }

  // The machine calls this when `time` runs out.
  step() {
    const p = this.params, cmd = this.command;
    this.time = 0;
    switch (cmd) {
      case 0x29:   // seek
        this.track[this.drive] = p[0];
        this.finish(this.ready() ? 0 : 0x10);
        return;
      case 0x12: case 0x13: case 0x1E: case 0x1F: {   // read, verify
        if (this.phase === 0) {
          if (!this.ready()) { this.finish(0x10); return; }
          const { count, size } = this.multi();
          this.track[this.drive] = p[0];
          if (count === 0) { this.finish(0); return; }
          const bytes = this.sectors(p[0], p[1], count, size);
          if (!bytes) { this.finish(0x18); return; }
          if (cmd === 0x1E || cmd === 0x1F) { this.finish(0); return; }
          this.buf = bytes;
          this.bufPos = 0;
          this.phase = 1;
        }
        if (this.bufPos < this.buf.length) {
          this.data = this.buf[this.bufPos++];
          this.status = BUSY | INT | NON_DMA;
          this.updateNmi();
          this.time = BYTE_TIME;
        } else {
          this.buf = null;
          this.phase = 0;
          this.finish(0);
        }
        return;
      }
      case 0x0A: case 0x0B: {   // write
        if (this.phase === 0) {
          if (!this.ready()) { this.finish(0x10); return; }
          if (this.disc.writeProtect) { this.finish(0x12); return; }
          const { count, size } = this.multi();
          this.track[this.drive] = p[0];
          if (count === 0) { this.finish(0); return; }
          if (!this.sectors(p[0], p[1], count, size)) { this.finish(0x18); return; }
          this.buf = new Uint8Array(count * size);
          this.bufPos = 0;
          this.phase = 2;
        }
        if (this.bufPos < this.buf.length) {
          // ask for the next byte (the data register write sets `time` again)
          this.status = BUSY | INT | NON_DMA;
          this.updateNmi();
        } else {
          this.writeSectors(p[0], p[1], this.buf);
          this.buf = null;
          this.phase = 0;
          this.finish(0);
        }
        return;
      }
      case 0x1B: {   // read ID: 4 bytes a sector (track, side, sector, size code)
        if (this.phase === 0) {
          if (!this.ready()) { this.finish(0x10); return; }
          const n = p[2] & 31;
          this.buf = new Uint8Array(n * 4);
          for (let i = 0; i < n; i++) this.buf.set([p[0], 0, i % 10, 1], i * 4);
          this.bufPos = 0;
          this.phase = 1;
        }
        if (this.bufPos < this.buf.length) {
          this.data = this.buf[this.bufPos++];
          this.status = BUSY | INT | NON_DMA;
          this.updateNmi();
          this.time = BYTE_TIME;
        } else {
          this.phase = 0;
          this.finish(0);
        }
        return;
      }
      case 0x23: {   // format: take the IDs, fill the track
        if (this.phase === 0) {
          if (!this.ready()) { this.finish(0x10); return; }
          if (this.disc.writeProtect) { this.finish(0x12); return; }
          this.buf = new Uint8Array((p[2] & 31) * 4);
          this.bufPos = 0;
          this.phase = 2;
        }
        if (this.bufPos < this.buf.length) {
          this.status = BUSY | INT | NON_DMA;
          this.updateNmi();
        } else {
          for (let s = 0; s < 10; s++) {
            const sec = this.disc.sector(this.side, p[0], s);
            if (sec) sec.fill(0xE5);
          }
          this.disc.changed = true;
          this.track[this.drive] = p[0];
          this.phase = 0;
          this.finish(0);
        }
        return;
      }
      default:
        this.finish(0x18);
    }
  }
}
