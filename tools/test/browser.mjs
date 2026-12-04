// Opens AcornEmu in a headless Chrome or Edge, loads a disc, and checks the
// page: no script errors, the machine starts and runs the disc, F9 makes the
// cursor keys and Ctrl the joystick and gives them back, a letter reaches
// the keyboard, it draws, a save state works, the Electron runs the disc too,
// and a program file runs from the URL. Runs with the Acorn ROMs when they
// are in web/roms/ and without them (?roms=0) too. Skipped when no browser
// is found (set BROWSER to one).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { findBrowser, serve, openPage, sleep, MARKER } from './cdp.mjs';
import { markerDisc, asmBytes } from './util.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const browser = findBrowser();
if (!browser) {
  console.log('No Chrome or Edge found: browser test skipped (set BROWSER)');
  process.exit(0);
}

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};

const TEXT = 'ACORNEMU IS RUNNING';
const program = asmBytes(`
        * = $2000
        ldx #0
p       lda msg,x
        sta $0900,x
        beq here
        inx
        bne p
here    jmp here
msg     .text "PROGRAM FILE RUNS", 0
`).bytes;

const server = serve(path.join(root, 'web'), {
  '/test.ssd': Buffer.from(markerDisc(TEXT, 'bbc')),
  '/test-elk.ssd': Buffer.from(markerDisc(TEXT, 'electron')),
  '/test.bin': Buffer.from(program),
});

async function waitFor(p, js, test, tries = 80) {
  let v;
  for (let i = 0; i < tries; i++) {
    await sleep(250);
    v = await p.eval(js).catch(() => undefined);
    if (test(v)) return v;
  }
  return v;
}

async function pageRun(query, label, body) {
  const opened = await openPage(browser, `http://127.0.0.1:${server.port}/${query}`);
  const p = opened.page;
  try {
    const started = await waitFor(p, '!!(window.acornemu && window.acornemu.machine)', (v) => v === true, 50);
    check(`${label}: the page makes a machine`, started === true);
    await p.eval('window.acornemu.start(), true');
    await body(p);
    const errors = p.errors();
    check(`${label}: no script errors`, !errors.length, JSON.stringify(errors).slice(0, 500));
  } finally {
    opened.close();
  }
}

const hasRoms = fs.existsSync(path.join(root, 'web', 'roms', 'bbc-os12.rom'));
try {
  for (const roms of hasRoms ? [true, false] : [false]) {
    const label = roms ? 'with the ROMs' : 'without the ROMs';
    await pageRun(`?file=test.ssd${roms ? '' : '&roms=0'}`, label, async (p) => {
      check(`${label}: ROMs as asked`, (await p.eval('window.acornemu.hasRoms')) === roms);
      let text = await waitFor(p, MARKER, (v) => v === TEXT);
      check(`${label}: the disc ran`, text === TEXT, text);

      // F9: the cursor keys and Ctrl are the joystick (left = 4, fire = 16)
      await p.eval('document.querySelector("canvas").focus(), true');
      await p.key('F9', 'F9', true);
      await p.key('F9', 'F9', false);
      await p.key('ArrowLeft', 'ArrowLeft', true);
      await p.key('ControlLeft', 'Control', true);
      await sleep(300);
      const joy = await p.eval('window.acornemu.machine.joy');
      check(`${label}: cursor keys and Ctrl are the joystick`, joy === (4 | 16), String(joy));
      await p.key('ArrowLeft', 'ArrowLeft', false);
      await p.key('ControlLeft', 'Control', false);
      // F9 again: a letter reaches the keyboard
      await p.key('F9', 'F9', true);
      await p.key('F9', 'F9', false);
      await p.key('KeyA', 'a', true);
      await sleep(150);
      const held = await p.eval('(() => { const m = window.acornemu.machine; return m.keyCount[m.keys.A]; })()');
      check(`${label}: A reaches the keyboard`, held > 0, String(held));
      await p.key('KeyA', 'a', false);

      // it draws
      const shot = await p.call('Page.captureScreenshot', { format: 'png' });
      const png = Buffer.from(shot.result.data, 'base64');
      fs.writeFileSync(path.join(os.tmpdir(), `acornemu-browser-${roms ? 'roms' : 'stub'}.png`), png);
      check(`${label}: a screenshot was taken`, png.length > 2000);

      // a save state into slot 1 and back
      const saved = await p.eval('window.acornemu.saveState(1).then(() => window.acornemu.listStates()).then((l) => !!l[0])');
      check(`${label}: save state slot 1`, saved === true);
      await p.eval('window.acornemu.machine.mem.fill(0, 0x900, 0x940), true');
      const loaded = await p.eval('window.acornemu.loadState(1)');
      check(`${label}: load state slot 1`, loaded === true);
      text = await p.eval(MARKER);
      check(`${label}: the restored machine has the program's text`, text === TEXT, text);

      // the Electron, from the settings
      await p.eval('window.acornemu.setModel("electron"), true');
      text = await waitFor(p, MARKER, (v) => v === TEXT);
      check(`${label}: the Electron runs the disc`, text === TEXT && (await p.eval('window.acornemu.machine.model')) === 'electron', text);
    });
  }

  // a program file with its addresses from the URL
  await pageRun('?program=test.bin&load=%262000&model=electron', 'program file', async (p) => {
    const text = await waitFor(p, MARKER, (v) => v === 'PROGRAM FILE RUNS');
    check('program file: ran at &2000 on the Electron', text === 'PROGRAM FILE RUNS', text);
  });
} catch (e) {
  check('the browser test ran', false, String(e.stack || e));
} finally {
  server.close();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
