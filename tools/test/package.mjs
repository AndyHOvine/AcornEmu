// The itch.io package, made as Hewco BASIC's release step makes it: tools/,
// web/, package.json and LICENSE copied to a new folder, examples/game.js
// copied over web/config.js, then
//   node tools/build.mjs <game.ssd> --name <pkg> title=<title> model=electron
// must give dist/<pkg>/index.html (a page that starts the Electron and runs
// the disc) and dist/<pkg>-itch.zip with index.html at its root. With esbuild
// installed (npm install) the --release build is checked too, and with a
// Chrome or Edge the built page is opened and must run the program.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser, serve, openPage, sleep, MARKER } from './cdp.mjs';
import { markerDisc } from './util.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'acornemu-package-'));

const TEXT = 'PACKAGED ACORN GAME';
const disc = markerDisc(TEXT, 'electron');

// The files in a ZIP: name -> contents (stored or deflated).
function readZip(buf) {
  const files = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054B50) eocd--;
  assert.ok(eocd >= 0, 'the ZIP has an end of directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014B50, 'a central directory entry');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    files[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

function build(dir, args) {
  const r = spawnSync(process.execPath, [path.join(dir, 'tools', 'build.mjs'), ...args], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) console.log(r.stdout, r.stderr);
  assert.equal(r.status, 0, 'build.mjs succeeded');
  return r.stdout;
}

let failed = false;
let closeServer = () => {};
try {
  const dir = path.join(work, 'acornemu');
  for (const d of ['tools', 'web']) fs.cpSync(path.join(root, d), path.join(dir, d), { recursive: true });
  for (const f of ['package.json', 'LICENSE']) fs.copyFileSync(path.join(root, f), path.join(dir, f));
  fs.copyFileSync(path.join(root, 'examples', 'game.js'), path.join(dir, 'web', 'config.js'));
  const game = path.join(work, 'My Game.ssd');
  fs.writeFileSync(game, disc);

  const out = build(dir, [game, '--name', 'mygame', 'title=My Acorn Game', 'model=electron']);
  assert.match(out, /itch\.io package: dist[\\/]mygame-itch\.zip/);
  const pkg = path.join(dir, 'dist', 'mygame');
  for (const f of ['index.html', 'config.js', 'config.base.js', 'LICENSE', 'js/acornemu.js', 'js/emu/acorn.js', 'js/emu/stubmos.js', 'css/acornemu.css']) {
    assert.ok(fs.existsSync(path.join(pkg, f)), `the package has ${f}`);
  }
  assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(pkg, 'games', 'mygame.ssd'))), disc, 'the disc is in games/');
  // the package's config: game.js with the program and the settings over it
  const config = (await import(pathToFileURL(path.join(pkg, 'config.js')).href)).default;
  assert.equal(config.model, 'electron');
  assert.equal(config.ui.title, 'My Acorn Game');
  assert.deepEqual(config.media, { file: 'games/mygame.ssd' });
  assert.equal(config.joystick.keyboard, false, "game.js's own options are kept");

  // the ZIP for itch.io: index.html at its root, the same files as the folder
  const zip = readZip(fs.readFileSync(path.join(dir, 'dist', 'mygame-itch.zip')));
  assert.ok(zip['index.html'], 'index.html at the root of the ZIP');
  assert.deepEqual(new Uint8Array(zip['games/mygame.ssd']), disc, 'the disc in the ZIP');
  assert.equal(zip['config.js'].toString(), fs.readFileSync(path.join(pkg, 'config.js'), 'utf8'));
  assert.ok(zip['js/host/audio-worklet.js'], 'the code in the ZIP');
  // the ROMs go in when they are in web/roms/, never the test tapes
  const romsHere = fs.existsSync(path.join(root, 'web', 'roms', 'bbc-os12.rom'));
  assert.equal(!!zip['roms/bbc-os12.rom'], romsHere, 'the ROMs in the ZIP when they are in web/roms/');
  assert.ok(!Object.keys(zip).some((n) => n.endsWith('.uef')), 'no test tapes in the ZIP');
  console.log('package: folder and ZIP ok');

  // a bad setting stops the build
  const bad = spawnSync(process.execPath, [path.join(dir, 'tools', 'build.mjs'), game, 'model=c64'], { cwd: dir, encoding: 'utf8' });
  assert.notEqual(bad.status, 0, 'model=c64 is refused');

  // --release, when esbuild is installed where the build can find it
  let esbuild = false;
  try { await import('esbuild'); esbuild = true; } catch { /* not installed */ }
  if (esbuild && fs.existsSync(path.join(root, 'node_modules'))) {
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    const rel = build(dir, [game, '--name', 'mygame-release', 'title=My Acorn Game', 'model=bbc', '--release', '--no-roms']);
    assert.match(rel, /Release: minified/);
    const js = fs.readFileSync(path.join(dir, 'dist', 'mygame-release', 'js', 'emu', 'acorn.js'), 'utf8');
    assert.ok(js.length < fs.readFileSync(path.join(root, 'web', 'js', 'emu', 'acorn.js'), 'utf8').length, 'minified');
    const crt = fs.readFileSync(path.join(dir, 'dist', 'mygame-release', 'js', 'host', 'renderer.js'), 'utf8');
    assert.ok(crt.startsWith('//') && crt.includes('Copyright (C) The VICE Team'), 'the VICE notice kept');
    assert.ok(!fs.existsSync(path.join(dir, 'dist', 'mygame-release', 'roms', 'bbc-os12.rom')), '--no-roms leaves the ROMs out');
    console.log('package: release build ok');
  } else {
    console.log('package: --release not checked (run npm install for esbuild)');
  }

  // the built page runs the disc on the Electron
  const browser = findBrowser();
  if (browser) {
    const server = serve(pkg);
    closeServer = server.close;
    const { page, close } = await openPage(browser, `http://127.0.0.1:${server.port}/`);
    try {
      let text = '';
      for (let i = 0; i < 80; i++) {
        await sleep(250);
        if (await page.eval('!!(window.acornemu && window.acornemu.machine)').catch(() => false)) {
          await page.eval('window.acornemu.start(), true');
          text = await page.eval(MARKER);
          if (text === TEXT) break;
        }
      }
      assert.equal(text, TEXT, 'the built page ran the disc');
      assert.equal(await page.eval('window.acornemu.machine.model'), 'electron', 'on the Electron');
      assert.deepEqual(page.errors(), [], 'no script errors');
      console.log('package: the built page runs the disc');
    } finally {
      close();
    }
  } else {
    console.log('package: no Chrome or Edge, the built page was not opened');
  }
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  closeServer();
  setTimeout(() => { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* in use */ } }, 800);
}
console.log(failed ? 'package: FAILED' : 'package: ok');
process.exitCode = failed ? 1 : 0;
