// Keys and joysticks.
//   Keys through the matrix: the BBC's System VIA (a key number on port A,
//   bit 7 back; CA2 when a key in rows 1-7 is held while the keyboard scans
//   itself), the Electron's keyboard in the ROM window (address line n low
//   picks column n). With the ROMs, the MOS itself reads them: OSBYTE 129
//   with a negative INKEY number (the Advanced User Guide's table, the same
//   numbers on the Electron for the keys it has) for each key name.
//   Joysticks: the BBC's ADC (uPD7002, 8-bit conversion in 4 ms, 12-bit in
//   10 ms, the end on the System VIA's CB1; left / up high, right / down low;
//   fire on PB4), the Electron's Plus 1 ADC ($FC70, $FC72) and First Byte's
//   interface ($FCC0).
import assert from 'node:assert/strict';
import { Acorn } from '../../web/js/emu/acorn.js';
import { stubMachine, load, stepUntil, runFrames, runUntil, roms, skipNote } from './util.mjs';

// The negative INKEY numbers (Advanced User Guide): INKEY(-n) tests the key with internal number n - 1.
const INKEY = {
  SHIFT: -1, CTRL: -2, Q: -17, 3: -18, 4: -19, 5: -20, F4: -21, 8: -22, F7: -23, '-': -24, '^': -25, LEFT: -26,
  F0: -33, W: -34, E: -35, T: -36, 7: -37, I: -38, 9: -39, 0: -40, '_': -41, DOWN: -42,
  1: -49, 2: -50, D: -51, R: -52, 6: -53, U: -54, O: -55, P: -56, '[': -57, UP: -58,
  CAPSLOCK: -65, A: -66, X: -67, F: -68, Y: -69, J: -70, K: -71, '@': -72, ':': -73, RETURN: -74,
  SHIFTLOCK: -81, S: -82, C: -83, G: -84, H: -85, N: -86, L: -87, ';': -88, ']': -89, DELETE: -90,
  TAB: -97, Z: -98, SPACE: -99, V: -100, B: -101, M: -102, ',': -103, '.': -104, '/': -105, COPY: -106,
  ESCAPE: -113, F1: -114, F2: -115, F3: -116, F5: -117, F6: -118, F8: -119, F9: -120, '\\': -121, RIGHT: -122,
};
const ELK_HAS = ['SHIFT', 'CTRL', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L',
  'Z', 'X', 'C', 'V', 'B', 'N', 'M', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'SPACE', 'RETURN', 'DELETE', 'ESCAPE',
  'COPY', 'LEFT', 'RIGHT', 'UP', 'DOWN', '-', ':', ';', ',', '.', '/', 'CAPSLOCK'];

// --- BBC: the matrix through the System VIA ---
{
  const m = stubMachine('bbc');
  const p = load(m, `
        * = $2000
        sei
        lda #$7F
        sta $FE43           ; port A: bit 7 in
        lda #$03
        sta $FE40           ; latch bit 3 low: the keyboard read a key at a time
        ldx #0
scan    stx $FE4F
        lda $FE4F
        sta $3000,x
        inx
        bpl scan
        lda #$0B
        sta $FE40           ; back to scanning on its own
done    jmp done
`);
  for (const held of [['A', 'SHIFT', 'RETURN', 'F0', 'RIGHT'], ['ESCAPE', 'CTRL', 'SPACE', 'Z', '\\', 'COPY', '1']]) {
    for (const k of held) m.key(k, true);
    m.cpu.pc = p.start;
    assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.done, 100000));
    const want = new Set(held.map((k) => -INKEY[k] - 1));
    for (let n = 0; n < 128; n++) {
      assert.equal((m.mem[0x3000 + n] & 0x80) !== 0, want.has(n), `key number ${n} (held: ${held})`);
    }
    // CA2 while the keyboard scans itself: only for keys in rows 1-7
    m.poke(0xFE4D, 0x01);
    stepUntil(m, () => false, 100);
    assert.ok(m.sysvia.ifr & 1, 'CA2 interrupt flag with a key held');
    for (const k of held) m.key(k, false);
    m.poke(0xFE4D, 0x01);
    stepUntil(m, () => false, 100);
    assert.ok(!(m.sysvia.ifr & 1), 'no CA2 with no keys');
  }
  m.key('SHIFT', true);
  m.poke(0xFE4D, 0x01);
  stepUntil(m, () => false, 100);
  assert.ok(!(m.sysvia.ifr & 1), 'SHIFT (row 0) gives no CA2');
  m.key('SHIFT', false);
  console.log('BBC keyboard matrix through the System VIA: ok');
}

// --- Electron: the matrix in the ROM window ---
{
  const m = stubMachine('electron');
  const p = load(m, `
        * = $2000
        sei
        lda #$08
        sta $FE05           ; ROM 8: the keyboard
        ldx #0
col     lda addrlo,x
        sta $70
        lda addrhi,x
        sta $71
        ldy #0
        lda ($70),y
        sta $3000,x
        inx
        cpx #14
        bne col
        lda #$0A
        sta $FE05
done    jmp done
addrlo  .byte $FE, $FD, $FB, $F7, $EF, $DF, $BF, $7F, $FF, $FF, $FF, $FF, $FF, $FF
addrhi  .byte $BF, $BF, $BF, $BF, $BF, $BF, $BF, $BF, $BE, $BD, $BB, $B7, $AF, $9F
`);
  // The Electron Advanced User Guide's matrix: address line A13 low reads
  // ESCAPE (bit 0), CAPS LK / FUNC (1), CTRL (2), SHIFT (3); A0 RIGHT (0), COPY (1), SPACE (3).
  m.key('SHIFT', true); m.key('ESCAPE', true); m.key('SPACE', true); m.key('A', true);
  m.cpu.pc = p.start;
  assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.done, 100000));
  assert.equal(m.mem[0x3000 + 13], 0x09, 'column 13: ESCAPE and SHIFT');
  assert.equal(m.mem[0x3000 + 0], 0x08, 'column 0: SPACE');
  const others = [...m.mem.subarray(0x3000, 0x300E)].map((v, i) => (i === 0 || i === 13 ? 0 : v));
  assert.equal(others.filter(Boolean).length, 1, 'one other column has a key (A)');
  console.log('Electron keyboard in the ROM window: ok');
}

// --- with the ROMs: each key name as the MOS's INKEY sees it ---
for (const model of ['bbc', 'electron']) {
  const r = roms(model);
  if (!r) { skipNote(`${model} INKEY test`, model); continue; }
  const names = model === 'bbc' ? Object.keys(INKEY) : ELK_HAS;
  const m = new Acorn({ model, roms: r });
  assert.ok(runUntil(m, () => m.readyCount > 0, 300), 'BASIC prompt');
  // For each key: OSBYTE 129 with X = INKEY number, Y = $FF; the result (X = $FF if held) to $3000 + i
  const list = names.map((n) => INKEY[n] & 0xFF);
  const code = [];
  list.forEach((v, i) => {
    code.push(0xA9, 129, 0xA2, v, 0xA0, 0xFF, 0x20, 0xF4, 0xFF, 0x8E, (0x3000 + i) & 0xFF, (0x3000 + i) >> 8);
  });
  code.push(0x60);
  let bad = [];
  for (const half of [0, 1]) {
    const held = names.filter((_, i) => (i & 1) === half);
    // at BASIC's next prompt: hold the keys and run the program (it returns to BASIC)
    let started = false;
    m.onReady(() => {
      m.cancelTyping();
      for (const k of held) m.key(k, true);
      m.injectProgram(code, 0x2000, 0x2000);
      started = true;
    });
    m.typeText('\r');
    assert.ok(runUntil(m, () => started, 100), 'BASIC prompt again');
    assert.ok(stepUntil(m, () => m.resumeRegs === null, 4000000), 'the program returned');
    for (let i = 0; i < names.length; i++) {
      const got = m.mem[0x3000 + i] === 0xFF;
      if (got !== held.includes(names[i])) bad.push(`${names[i]} ${got ? 'held' : 'not held'}`);
    }
    m.releaseAllKeys();
    runFrames(m, 10);
  }
  assert.deepEqual(bad, [], `${model}: keys the MOS sees wrongly`);
  console.log(`${model}: ${names.length} key names read by the MOS's INKEY: ok`);
}

// --- BBC joystick: the ADC ---
{
  const m = stubMachine('bbc');
  const p = load(m, `
        * = $2000
        sei
        lda #$7F
        sta $FE4E
        lda #$10
        sta $FE4D           ; CB1's flag clear
conv    lda #0              ; patched: the channel (and bit 3 for 12 bits)
        sta $FEC0
wait    lda $FE4D
        and #$10
        beq wait
        lda $FEC1
        sta $70
        lda $FEC2
        sta $71
        lda $FEC0
        sta $72
        lda $FE40
        sta $73
done    jmp done
`);
  const read = (ch, bits) => {
    m.mem[p.labels.conv + 1] = ch | (bits === 12 ? 8 : 0);
    m.cpu.pc = p.start;
    assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.wait, 1000));
    const t0 = m.cycles;
    assert.ok(stepUntil(m, () => m.cpu.pc === p.labels.done, 100000));
    return { hi: m.mem[0x70], lo: m.mem[0x71], status: m.mem[0x72], pb: m.mem[0x73], ms: (m.cycles - t0) / 2000 };
  };
  m.setJoystick(0);
  let r = read(0, 8);
  assert.equal(r.hi, 0x80, 'centre');
  assert.ok(Math.abs(r.ms - 4) < 0.1, `8-bit conversion ${r.ms} ms`);
  r = read(1, 12);
  assert.ok(Math.abs(r.ms - 10) < 0.1, `12-bit conversion ${r.ms} ms`);
  m.setJoystick(4 | 1);
  assert.equal(read(0, 8).hi, 0xFF, 'left: channel 0 high');
  assert.equal(read(1, 8).hi, 0xFF, 'up: channel 1 high');
  m.setJoystick(8 | 2 | 16);
  r = read(0, 8);
  assert.equal(r.hi, 0x00, 'right: channel 0 low');
  assert.equal(r.status & 0x43, 0x40, 'status: done, channel 0');
  assert.equal(r.pb & 0x10, 0, 'fire: PB4 low');
  assert.equal(read(1, 8).hi, 0x00, 'down: channel 1 low');
  m.setJoystick(0);
  assert.equal(read(1, 8).pb & 0x10, 0x10, 'no fire: PB4 high');
  console.log('BBC joystick through the ADC (4 ms / 10 ms, CB1, PB4): ok');
}

// --- Electron: Plus 1 and First Byte ---
{
  const m = stubMachine('electron', { joystick: 'adc' });
  const conv = (ch) => {
    m.poke(0xFC70, ch);
    runFrames(m, 1);
    return { v: m.peek(0xFC70), s: m.peek(0xFC72) };
  };
  assert.equal(conv(0).v, 128, 'Plus 1 centre');
  m.setJoystick(4 | 1 | 16);
  assert.equal(conv(0).v, 255, 'Plus 1 left: 255');
  let r = conv(1);
  assert.equal(r.v, 255, 'Plus 1 up: 255');
  assert.equal(r.s & 0x50, 0x00, 'Plus 1 status: conversion done (bit 6 low), fire (bit 4 low)');
  m.setJoystick(8 | 2);
  assert.equal(conv(0).v, 1, 'Plus 1 right');
  r = conv(1);
  assert.equal(r.v, 1, 'Plus 1 down');
  assert.equal(r.s & 0x10, 0x10, 'no fire');
  m.poke(0xFC70, 0);
  assert.equal(m.peek(0xFC72) & 0x40, 0x40, 'converting: bit 6 high');

  const f = stubMachine('electron', { joystick: 'firstbyte' });
  assert.equal(f.peek(0xFCC0), 0xFF, 'First Byte: nothing');
  f.setJoystick(1 | 8 | 16);
  assert.equal(f.peek(0xFCC0), 0xFF & ~(1 | 8 | 16), 'First Byte: up, right, fire low');
  assert.equal(f.peek(0xFC70), 0xFF, 'no Plus 1 with First Byte');
  console.log('Electron Plus 1 ADC and First Byte joystick: ok');
}

console.log('input: ok');
