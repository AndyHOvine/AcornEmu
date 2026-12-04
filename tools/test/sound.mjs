// Sound registers and the notes they make.
//   BBC Micro: the SN76489 written as the MOS writes it (the byte on the
//   System VIA's port A, the slow data bus, then the sound chip's write
//   enable, latch bit 0, low and high again); a tone of period N is
//   4 MHz / (32 N) (the SN76489 data sheet with the BBC's 4 MHz clock);
//   attenuation 15 is silence.
//   Electron: $FE06 = S with $FE07 bits 1-2 = 01 plays 1 MHz / (32 (S + 1))
//   (measured on Electrons in vgm2electron's notes; the Advanced User Guide's
//   1 MHz / (16 (S + 1)) is the rate the output flips).
import assert from 'node:assert/strict';
import { stubMachine, load, stepUntil, runFrames } from './util.mjs';

// The frequency of the samples (rising zero crossings a second).
function frequency(samples, rate) {
  let n = 0, first = -1, last = -1;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) { if (first < 0) first = i; last = i; n++; }
  }
  return n > 1 ? ((n - 1) * rate) / (last - first) : 0;
}

function collect(m, frames) {
  m.sound.take();
  const parts = [];
  for (let i = 0; i < frames; i++) { m.runFrame(); parts.push(Float32Array.from(m.sound.take())); }
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

{
  const m = stubMachine('bbc');
  const p = load(m, `
        * = $2000
        sei
        lda #$FF
        sta $FE43
        ldx #0
next    lda bytes,x
        sta $FE4F           ; the slow data bus
        lda #$00
        sta $FE40           ; sound write enable low
        nop
        nop
        nop
        nop
        lda #$08
        sta $FE40           ; and high
        inx
        cpx count
        bne next
        cli
done    jmp done
count   .byte 4
bytes   .byte $8E, $0F, $90, $E4    ; tone 1: period $0FE; volume 0; noise: white, rate 0
`);
  m.cpu.pc = p.start;
  assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.done, 100000));
  const sn = m.sound;
  assert.equal(sn.reg[0], 0x0FE, 'tone 1 period');
  assert.equal(sn.attenuation(0), 0, 'tone 1 loudest');
  assert.equal(sn.reg[6], 4, 'noise: white, rate 0');
  const hz = 4000000 / (32 * 0x0FE);
  assert.ok(Math.abs(sn.toneHz(0) - hz) < 0.01);
  const f = frequency(collect(m, 50), sn.sampleRate);
  assert.ok(Math.abs(f - hz) / hz < 0.01, `tone measured ${f.toFixed(1)} Hz, expected ${hz.toFixed(1)}`);
  // silence
  m.mem[p.labels.bytes] = 0x9F;
  m.mem[p.labels.count] = 1;
  m.cpu.pc = p.start;
  assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.done, 100000));
  assert.equal(sn.attenuation(0), 15);
  const quiet = collect(m, 50).slice(4800);
  assert.ok(Math.max(...quiet.map(Math.abs)) < 0.01, 'attenuation 15 is silent');
  console.log(`BBC SN76489 through the slow data bus: ${f.toFixed(1)} Hz for period $0FE (${hz.toFixed(1)}): ok`);
}

{
  const m = stubMachine('electron');
  const S = 63;
  m.poke(0xFE06, S);
  m.poke(0xFE07, (6 << 3) | 2);
  const hz = 1000000 / (32 * (S + 1));
  const f = frequency(collect(m, 50), m.sound.sampleRate);
  assert.ok(Math.abs(f - hz) / hz < 0.01, `Electron tone ${f.toFixed(1)} Hz, expected ${hz.toFixed(1)}`);
  m.poke(0xFE07, 6 << 3);
  const quiet = collect(m, 50).slice(4800);
  assert.ok(Math.max(...quiet.map(Math.abs)) < 0.01, 'sound off when $FE07 bits 1-2 are not 01');
  console.log(`Electron sound: ${f.toFixed(1)} Hz for S = ${S} (${hz.toFixed(1)}): ok`);
}

console.log('sound: ok');
