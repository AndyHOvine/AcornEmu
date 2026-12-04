// Interrupts and speed against the machines' documented timing.
//   BBC Micro: the vertical sync interrupt (System VIA CA1) 50.08 times a
//   second (312 lines of 64 us with the MOS's MODEs), starting on line 272
//   (R7 34 rows x 8 lines); the User VIA's timer 1 in one-shot mode
//   interrupting N + 1.5 us after it is started (the 6522 data sheet), so
//   started at the sync with N = 140 x 64 - 2 it lands on line 100 of the
//   next frame.
//   Electron: the display end interrupt on the picture's last line (255, or
//   249 in MODEs 3 and 6) at the start of its horizontal sync (cycle 96), the
//   real time clock interrupt at the start of line 99, once a frame each
//   (David Banks's and Dominic Plunkett's ULA in hoglet67/ElectronFpga,
//   ElectronULA.vhd; Elkulator). Speed: a 5-cycle loop (DEX / JMP) in RAM runs at half
//   the BBC's speed in MODEs 4-6 (RAM at 1 MHz: "machine code in MODEs 4-6
//   runs at exactly half the speed of the BBC Micro", Acorn User, 1983,
//   "Speed: the big difference"), slower still in MODEs 0-3 where the ULA
//   has the RAM for 40 us of each of the picture's 256 lines (ElectrEm's notes
//   quoted in MAME's electron_ula.cpp), and at the BBC's full speed in ROM.
import assert from 'node:assert/strict';
import { stubMachine, load, stepUntil, runFrames } from './util.mjs';

// --- BBC vertical sync ---
{
  const m = stubMachine('bbc');
  // the line the flag is set on
  m.poke(0xFE4E, 0x7F);         // interrupts off: watch the flag
  m.poke(0xFE4D, 0x02);
  assert.ok(stepUntil(m, () => m.sysvia.ifr & 2, 100000));
  assert.equal(m.video.line, 272, 'CA1 flag set on line 272');
  const t0 = m.cycles;
  m.poke(0xFE4D, 0x02);
  assert.ok(stepUntil(m, () => m.sysvia.ifr & 2, 100000));
  const period = m.cycles - t0;
  assert.ok(Math.abs(period - 39936) <= 8, `vsync every ${period} cycles, expected 39936 (19968 us)`);
  console.log(`BBC vertical sync: line 272, every ${period / 2} us (${(2e6 / period).toFixed(2)} Hz): ok`);

  // as an interrupt: count IRQs through the stub's IRQ1V for 5 seconds
  const n0 = countIrqs(m, 250);
  assert.ok(n0 >= 249 && n0 <= 251, `${n0} vsync interrupts in 250 frames`);
  console.log(`BBC vertical sync interrupt: ${n0} in 250 frames: ok`);
}

function countIrqs(m, frames) {
  m.poke(0xFE4E, 0x82);
  const p = load(m, `
        * = $0900
handler inc count
        bne old
        inc count+1
old     jmp ($0904)        ; the stub's own handler (clears the VIAs)
count   .word 0
`);
  // chain in front of IRQ1V
  m.mem[0x904] = m.mem[0x204]; m.mem[0x905] = m.mem[0x205];
  m.mem[0x204] = p.start & 0xFF; m.mem[0x205] = p.start >> 8;
  runFrames(m, frames);
  return m.mem[p.labels.count] | (m.mem[p.labels.count + 1] << 8);
}

// --- BBC User VIA timer 1, one shot ---
{
  const m = stubMachine('bbc');
  const T = 140 * 64 - 2;
  const p = load(m, `
        * = $2000
        sei
        lda #$7F
        sta $FE4E
        sta $FE6E
        lda #$00
        sta $FE6B
        lda #$02
        sta $FE4D
wait    lda $FE4D
        and #$02
        beq wait
        lda #<${T}
        sta $FE64
        lda #>${T}
start   sta $FE65
t1      bit $FE6D
        bvc t1
done    jmp done
`);
  m.cpu.pc = p.start;
  assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.t1, 100000));
  const c0 = m.cycles;   // the write to $FE65 has just ended
  assert.ok(stepUntil(m, () => m.uservia.ifr & 0x40, 100000));
  const us = (m.cycles - c0) / 2;
  assert.ok(Math.abs(us - (T + 1.5)) <= 1, `timer 1 ran ${us} us, expected ${T + 1.5}`);
  assert.equal(m.video.line, 100, 'timer 1 ran out on line 100');
  console.log(`BBC User VIA timer 1 one shot: ${us} us (N + 1.5), on line ${m.video.line}: ok`);
}

// --- Electron interrupts ---
{
  for (const mode of [6, 2]) {
    const m = stubMachine('electron');
    m.poke(0xFE07, mode << 3);
    m.poke(0xFE00, 0);                        // interrupts off: watch the flags
    m.poke(0xFE05, 0x70 | 10);
    const de = mode === 6 ? 249 : 255;
    for (let k = 0; k < 2; k++) {
      assert.ok(stepUntil(m, () => m.ula.isr & 0x04, 100000));
      const at = { line: m.ula.line, cycle: m.ula.cycle };
      assert.ok(at.line === de && at.cycle >= 96 && at.cycle <= 99, `MODE ${mode}: display end at ${JSON.stringify(at)}, expected line ${de} cycle 96`);
      m.poke(0xFE05, 0x10 | 10);
    }
    m.poke(0xFE05, 0x20 | 10);
    assert.ok(stepUntil(m, () => m.ula.isr & 0x08, 100000));
    assert.ok(m.ula.line === 99 && m.ula.cycle <= 3, `RTC at line ${m.ula.line} cycle ${m.ula.cycle}`);
    m.poke(0xFE05, 0x20 | 10);
    const t0 = m.cycles;
    assert.ok(stepUntil(m, () => m.ula.isr & 0x08, 100000));
    assert.ok(Math.abs(m.cycles - t0 - 39936) <= 4, `RTC every ${m.cycles - t0} cycles`);
    console.log(`Electron MODE ${mode}: display end line ${de} cycle 96, RTC line 99, once a frame: ok`);
  }
}

// --- speed: DEX / JMP iterations in one frame (39936 cycles) ---
function loopsPerFrame(m, at, inRom) {
  const code = [0xCA, 0x4C, at & 0xFF, at >> 8];   // loop: DEX / JMP loop (5 cycles, as DEX / BNE taken)
  if (inRom) m.mem.set(code, at); else code.forEach((v, i) => m.poke(at + i, v));
  m.cpu.trapFlags[at] = 1;
  const old = m.cpu.onTrap;
  let n = 0;
  m.cpu.onTrap = (pc) => { if (pc === at) { n++; return false; } return old(pc); };
  m.cpu.i = 1;                               // no interrupts while timing
  m.cpu.pc = at;
  m.runCycles(39936 * 3);                    // settle
  n = 0;
  m.runCycles(39936 * 10);
  m.cpu.onTrap = old;
  m.cpu.trapFlags[at] = 0;
  return n / 10;
}

{
  const bbc = loopsPerFrame(stubMachine('bbc'), 0x2000, false);
  const results = {};
  for (const mode of [5, 4, 2, 0]) {
    const m = stubMachine('electron');
    m.poke(0xFE07, mode << 3);
    results[mode] = loopsPerFrame(m, 0x2000, false);
  }
  const rom = loopsPerFrame(stubMachine('electron'), 0xE000, true);
  console.log(`  BBC RAM ${bbc}, Electron RAM MODE 5 ${results[5]}, MODE 4 ${results[4]}, MODE 2 ${results[2]}, MODE 0 ${results[0]}, ROM ${rom} loops a frame`);
  assert.ok(Math.abs(bbc - 39936 / 5) <= 1, 'BBC: 5 cycles (2.5 us) a loop');
  assert.ok(Math.abs(results[5] / bbc - 0.5) < 0.002, 'Electron MODE 5: half the BBC');
  assert.ok(Math.abs(results[4] / bbc - 0.5) < 0.002, 'Electron MODE 4: half the BBC');
  // MODEs 0-3: 256 lines with 24 us of the 64 for the CPU, 56 with all 64
  const expect = (256 * 24 + 56 * 64) / (312 * 64);
  for (const mode of [2, 0]) {
    const ratio = results[mode] / results[5];
    assert.ok(Math.abs(ratio - expect) < 0.03, `MODE ${mode}: ${ratio.toFixed(3)} of MODE 5's speed, expected ${expect.toFixed(3)}`);
  }
  assert.ok(Math.abs(rom / bbc - 1) < 0.002, 'Electron ROM: the BBC\'s speed');
  console.log(`Electron speed: MODE 5 ${(results[5] / bbc).toFixed(3)} x BBC, MODE 2 ${(results[2] / results[5]).toFixed(3)} x MODE 5 (expected ${expect.toFixed(3)}), ROM ${(rom / bbc).toFixed(3)} x BBC: ok`);
}

console.log('timing: ok');
