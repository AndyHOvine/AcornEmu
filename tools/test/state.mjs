// Save states: a machine restored from a state runs on exactly as the
// original does (memory, picture and CPU the same frames later), for both
// models, with the stub MOS and with the ROMs; and the stub MOS module is
// up to date with its source (tools/make-stubmos.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Acorn } from '../../web/js/emu/acorn.js';
import { makeStub } from '../make-stubmos.mjs';
import { runFrames, roms, asmBytes } from './util.mjs';

const current = fs.readFileSync(new URL('../../web/js/emu/stubmos.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
assert.equal(current, makeStub(), 'web/js/emu/stubmos.js is out of date: run npm run stubmos');
console.log('stub MOS module up to date: ok');

// a program that keeps changing the screen, the palette, the sound and sideways RAM
const busy = (elk) => asmBytes(`
        * = $1100
loop    inc $5900,x
        inx
        lda $5900,x
        sta $8000,x
        ${elk ? 'sta $FE06' : 'sta $FE4F'}
        jmp loop
`).bytes;

for (const model of ['bbc', 'electron']) {
  for (const withRoms of [false, true]) {
    const r = withRoms ? roms(model) : null;
    if (withRoms && !r) { console.log(`  skipped: ${model} with the ROMs`); continue; }
    const make = () => new Acorn({ model, roms: r || {} });
    const a = make();
    if (!withRoms) {
      a.injectProgram(busy(model === 'electron'), 0x1100);
      a.poke(model === 'electron' ? 0xFE05 : 0xFE30, model === 'electron' ? 12 : 4);
      if (model === 'electron') a.poke(0xFE05, 4);
    }
    runFrames(a, 30);
    const s = JSON.parse(JSON.stringify(a.saveState(), (k, v) => (ArrayBuffer.isView(v) ? { $t: v.constructor.name, d: Array.from(v) } : v)),
      (k, v) => (v && v.$t ? new globalThis[v.$t](v.d) : v));
    runFrames(a, 20);
    const b = make();
    b.loadState(s);
    runFrames(b, 20);
    assert.deepEqual(b.mem, a.mem, `${model}${withRoms ? ' with the ROMs' : ''}: memory`);
    assert.deepEqual(b.fb, a.fb, `${model}: picture`);
    assert.equal(b.cpu.pc, a.cpu.pc, `${model}: PC`);
    assert.equal(b.cycles, a.cycles, `${model}: cycles`);
    assert.deepEqual(b.slotBytes(4), a.slotBytes(4), `${model}: sideways RAM`);
    console.log(`${model}${withRoms ? ' with the ROMs' : ''}: restored state runs on the same: ok`);
  }
}
console.log('state: ok');
