// Programs put in and started: injectProgram without the ROMs (a MODE 4
// picture drawn) and with them (back to BASIC after); discs and tapes run
// with autoRun as the machines run them, without the ROMs (the stub MOS's
// OSFILE / OSCLI) and with them (DFS 1.20 from SHIFT + BREAK; CHAIN"" from
// tape; an Electron's disc as a tape); the MOS and BASIC starting on both.
//
// The disc and tape are made as Hewco BASIC makes them: a !BOOT of
// CHAIN "LOADER", a BASIC LOADER of star commands (*RUN LOADB, *RUN PROG),
// LOADB loading B1 to &2000 with OSFILE and copying it to sideways RAM slot 4,
// PROG at &1900 marking that it ran.
import assert from 'node:assert/strict';
import { Acorn } from '../../web/js/emu/acorn.js';
import { makeSsd, makeUef, makeBasic, Disc, parseUef, tapeFiles } from '../../web/js/emu/media.js';
import { stubMachine, runFrames, runUntil, asmBytes, roms, skipNote, teletextLines, aPercent, localFile, writePng } from './util.mjs';

const X0 = 80, Y0 = 17;

// --- injectProgram without the ROMs: MODE 4's screen filled with a pattern ---
for (const model of ['bbc', 'electron']) {
  const m = new Acorn({ model });
  const prog = asmBytes(`
        * = $1100
        lda #$58
        sta $71
        lda #0
        sta $70
        ldy #0
fill    lda #$F0            ; 4 pixels on, 4 off
        sta ($70),y
        iny
        bne fill
        inc $71
        bpl fill
        lda #$AA
        sta $80
here    jmp here
`);
  m.injectProgram(prog.bytes, 0x1100, 0x1100);
  assert.equal(m.cpu.pc, 0x1100, `${model}: started at once`);
  runFrames(m, 20);
  assert.equal(m.mem[0x80], 0xAA, `${model}: the program ran`);
  const fb = m.fb;
  for (let x = 0; x < 640; x++) {
    const want = (x >> 3) & 1 ? 0 : 7;
    assert.equal(fb[(Y0 + 100) * 800 + X0 + x], want, `${model}: MODE 4 pixel ${x}`);
  }
  console.log(`${model}: injectProgram without the ROMs, MODE 4 drawn: ok`);
}

// --- the files of a game as Hewco BASIC lays them out ---
function gameFiles(model) {
  const elk = model === 'electron';
  const prog = asmBytes(`
        * = $1900
        lda #$AA
        sta $70
here    jmp here
`);
  // LOADB: OSFILE "B1" to &2000, then copy 4K into sideways RAM slot 4
  const loadb = asmBytes(`
        * = $6000
        ldx #<block
        ldy #>block
        lda #$FF
        jsr $FFDD
        sei                 ; (the Electron MOS's interrupt code pages ROM ?$F4 back in)
        ${elk ? 'lda #12\n        sta $FE05\n        lda #4\n        sta $FE05' : 'lda #4\n        sta $FE30'}
        ldx #$10            ; 16 pages
        ldy #0
copy    lda $2000,y
copyto  sta $8000,y
        iny
        bne copy
        inc copy+2
        inc copyto+2
        dex
        bne copy
        lda $F4
        sta ${elk ? '$FE05' : '$FE30'}
        cli
        rts
block   .word name
        .word $2000, 0      ; load address
        .word 0, 0          ; exec
        .word 0, 0
        .word 0, 0
name    .text "B1"
        .byte 13
`);
  const b1 = new Uint8Array(0x1000);
  for (let i = 0; i < b1.length; i++) b1[i] = (i * 7 + 3) & 0xFF;
  const loader = makeBasic(['*RUN LOADB', '*RUN PROG']);
  return {
    b1,
    files: [
      { name: 'LOADER', load: elk ? 0xFFFF0E00 : 0xFFFF1900, exec: 0xFFFF8023, data: loader },
      { name: 'LOADB', load: 0x6000, exec: 0x6000, data: loadb.bytes },
      { name: 'B1', load: 0x2000, exec: 0x2000, data: b1 },
      { name: 'PROG', load: 0x1900, exec: 0x1900, data: prog.bytes },
    ],
  };
}

function ssdFor(model) {
  const g = gameFiles(model);
  const boot = Uint8Array.from(Array.from('CHAIN "LOADER"\r', (c) => c.charCodeAt(0)));
  return { b1: g.b1, ssd: makeSsd([{ name: '!BOOT', load: 0, exec: 0, data: boot }, ...g.files], { title: 'HEWCO', boot: 3 }) };
}

function uefFor(model) {
  const g = gameFiles(model);
  return { b1: g.b1, uef: makeUef(g.files) };
}

function checkGame(m, b1, label, frames) {
  const ok = runUntil(m, () => m.mem[0x70] === 0xAA, frames);
  if (!ok && process.env.PNG) writePng(`fail-${label.replace(/\W+/g, '-')}.png`, m);
  assert.ok(ok, `${label}: PROG ran${m.messages.length ? ` (${m.messages.join('; ')})` : ''}`);
  assert.deepEqual(m.slotBytes(4).subarray(0, b1.length), b1, `${label}: B1 in sideways RAM slot 4`);
  console.log(`${label}: ok`);
}

// the disc and tape makers against their own readers
{
  const { ssd } = ssdFor('bbc');
  const cat = new Disc(ssd).catalogue();
  assert.deepEqual(cat.files.map((f) => f.name).sort(), ['!BOOT', 'B1', 'LOADB', 'LOADER', 'PROG']);
  assert.equal(cat.boot, 3);
  const t = tapeFiles(parseUef(uefFor('bbc').uef));
  assert.deepEqual(t.map((f) => `${f.name}:${f.data.length}:${f.crcErrors}`), gameFiles('bbc').files.map((f) => `${f.name}:${f.data.length}:0`));
  assert.deepEqual(t[2].data, gameFiles('bbc').b1);
}

// --- without the ROMs: the stub MOS runs the !BOOT's LOADER, or the tape's ---
for (const model of ['bbc', 'electron']) {
  {
    const m = new Acorn({ model });
    const { b1, ssd } = ssdFor(model);
    m.autoRun(ssd, 'game.ssd');
    checkGame(m, b1, `${model}: .ssd without the ROMs (stub OSFILE / OSCLI)`, 50);
  }
  {
    const m = new Acorn({ model });
    const { b1, uef } = uefFor(model);
    m.autoRun(uef, 'game.uef');
    checkGame(m, b1, `${model}: .uef without the ROMs`, 50);
  }
}

// --- with the ROMs ---
for (const model of ['bbc', 'electron']) {
  const r = roms(model);
  if (!r) { skipNote(`${model} ROM tests`, model); continue; }
  // power on to BASIC's prompt
  {
    const m = new Acorn({ model, roms: r });
    assert.ok(runUntil(m, () => m.readyCount > 0, 300), `${model}: BASIC's prompt`);
    if (model === 'bbc') {
      const t = teletextLines(m).join('\n');
      assert.ok(/BBC Computer 32K/.test(t) && /BASIC/.test(t) && /^>/m.test(t), `BBC start-up screen:\n${t}`);
    }
    runFrames(m, 5);
    const lit = m.fb.reduce((n, v) => n + (v ? 1 : 0), 0);
    assert.ok(lit > 500, `${model}: the start-up screen drawn (${lit} pixels lit)`);
    if (process.env.PNG) writePng(`${model}-boot.png`, m);
    m.typeText('A%=6*7\r');
    runFrames(m, 60);
    assert.equal(aPercent(m), 42, `${model}: typed A%=6*7`);
    // a program put in at the prompt returns to BASIC
    m.injectProgram(asmBytes(`
        * = $2000
        lda #$55
        sta $70
        rts
`).bytes, 0x2000);
    runFrames(m, 5);
    assert.equal(m.mem[0x70], 0x55, `${model}: injected program ran`);
    m.typeText('A%=A%+1\r');
    runFrames(m, 60);
    assert.equal(aPercent(m), 43, `${model}: back in BASIC after it`);
    console.log(`${model}: MOS and BASIC start, typing, injectProgram at the prompt: ok`);
  }
  // a tape: CHAIN""
  {
    const m = new Acorn({ model, roms: r });
    const { b1, uef } = uefFor(model);
    m.autoRun(uef, 'game.uef');
    checkGame(m, b1, `${model}: .uef with the ROMs (CHAIN"")`, 3000);
  }
  // a disc: DFS 1.20 on the BBC; on the Electron, the disc's files as a tape
  {
    const m = new Acorn({ model, roms: r });
    const { b1, ssd } = ssdFor(model);
    m.autoRun(ssd, 'game.ssd');
    checkGame(m, b1, `${model}: .ssd with the ROMs (${model === 'bbc' ? 'SHIFT + BREAK, DFS 1.20' : 'as a tape'})`, 3000);
  }
}

// --- Elkulator's Electron introduction tape, if it is in web/roms ---
{
  const intro = localFile('electron-intro.uef');
  const r = roms('electron');
  if (!intro || !r) console.log('  skipped: Electron introduction tape (web/roms/electron-intro.uef and the Electron ROMs)');
  else {
    // CHAIN"" loads INTRO (4437 bytes of BASIC), which goes to MODE 5 and asks
    // in yellow whether the cassette recorder has motor control
    const m = new Acorn({ model: 'electron', roms: r });
    m.autoRun(intro, 'intro.uef');
    assert.equal(m.tapeList[0].name, 'INTRO');
    const ok = runUntil(m, () => m.ula.mode === 5 && !m.tape.motor && m.fb.some((v) => v === 3), 1500);
    if (process.env.PNG) writePng('electron-intro.png', m);
    assert.ok(ok, `Electron introduction tape: INTRO loaded and running (tape at ${m.tape.pos}, MODE ${m.ula.mode})`);
    console.log(`Electron introduction tape: INTRO loaded by the MOS and running in MODE 5: ok`);
  }
}

console.log('programs: ok');
