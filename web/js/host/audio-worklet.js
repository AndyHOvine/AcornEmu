// Ring-buffer player. The main thread posts Float32Array chunks; we report
// the buffer level back so it can trim the generation rate.

class AcornEmuAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(32768);
    this.read = 0;
    this.write = 0;
    this.count = 0;
    this.last = 0;
    this.frames = 0;
    // More than `most` samples waiting (after the page stalled and the main loop caught up)
    // drops the oldest down to `keep`, so the sound is never long behind the picture.
    this.most = Math.round(sampleRate * 0.2);
    this.keep = Math.round(sampleRate * 0.06);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d === 'clear') { this.read = this.write = this.count = 0; return; }
      const n = d.length, buf = this.buf, size = buf.length;
      for (let i = 0; i < n; i++) {
        if (this.count === size) { this.read = (this.read + 1) % size; this.count--; }
        buf[this.write] = d[i];
        this.write = (this.write + 1) % size;
        this.count++;
      }
      if (this.count > this.most) {
        const drop = this.count - this.keep;
        this.read = (this.read + drop) % size;
        this.count -= drop;
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const ch0 = out[0];
    const buf = this.buf, size = buf.length;
    for (let i = 0; i < ch0.length; i++) {
      if (this.count > 0) {
        this.last = buf[this.read];
        this.read = (this.read + 1) % size;
        this.count--;
      } else {
        this.last *= 0.995;  // fade instead of clicking on underrun
      }
      ch0[i] = this.last;
    }
    for (let c = 1; c < out.length; c++) out[c].set(ch0);
    if (++this.frames % 8 === 0) this.port.postMessage(this.count);
    return true;
  }
}

registerProcessor('acornemu-audio', AcornEmuAudio);
