// Builds an itch.io-ready package.
//   npm run build                         -> dist/acornemu/ and dist/acornemu-itch.zip (web/ as configured)
//   node tools/build.mjs --name mygame    -> dist/mygame/ and dist/mygame-itch.zip
//   node tools/build.mjs game.ssd model=electron title="My Game"
//       bundles game.ssd (or a .dsd, .uef, .zip or .bin) and sets it up in the
//       package's config, on top of web/config.js. The package is named after
//       the file unless --name is given. Settings also work without a file, on
//       top of web/config.js.
//   node tools/build.mjs --release        minifies JS, CSS and HTML (needs npm install)
//   node tools/build.mjs --no-roms        leaves the Acorn ROMs out (the page runs AcornEmu's own MOS)
//
// Settings: model (bbc/electron), title, joykeys (1/0), joystick (adc/firstbyte/none),
// swram (1/0), tapespeed (fast/real), load and exec (a .bin's addresses, e.g. 1900 in hex),
// crt (1/0), filter (1/0), border (normal/full/tight/none),
// autostart (1/0 or text to type), minimal (1/0),
// touchkeys (keys for the on-screen buttons, e.g. RETURN,SPACE,Y; none for no buttons),
// touchstick (directions the touch stick gives, e.g. left,right; none for no stick),
// touchfire (the touch fire buttons: fire, up, down, left, right or a key name,
// each optionally with :label, e.g. up:JUMP,fire:DASH; none for no buttons),
// touchslide (1/0: a finger sliding onto the stick or a fire button takes it).
//
// itch.io needs index.html at the root of the ZIP; upload the ZIP as an
// "HTML" project and tick "This file will be played in the browser".
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
let name = null;
let release = false;
let noRoms = false;
let gameFile = null;
const settings = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--name') name = args[++i];
  else if (a === '--release') release = true;
  else if (a === '--no-roms') noRoms = true;
  else if (/^[a-z]+=/i.test(a)) settings[a.slice(0, a.indexOf('=')).toLowerCase()] = a.slice(a.indexOf('=') + 1);
  else if (gameFile) {
    console.error(`Only one game file can be given (got ${path.basename(gameFile)} and ${a}).`);
    console.error('Put names with spaces in quotes: --name "My Game"');
    process.exit(1);
  } else gameFile = path.resolve(a);
}
if (gameFile && !fs.existsSync(gameFile)) {
  console.error(`File not found: ${gameFile}`);
  process.exit(1);
}
const SETTINGS = ['model', 'title', 'joykeys', 'joystick', 'swram', 'tapespeed', 'load', 'exec', 'crt', 'filter', 'border', 'autostart',
  'minimal', 'touchkeys', 'touchstick', 'touchfire', 'touchslide'];
const unknown = Object.keys(settings).filter((k) => !SETTINGS.includes(k));
if (unknown.length) {
  console.error(`Unknown setting: ${unknown.join(', ')}. Settings are: ${SETTINGS.join(', ')}.`);
  process.exit(1);
}
const fail = (msg) => { console.error(msg); process.exit(1); };
// 'RETURN,SPACE,Y' -> ['RETURN', 'SPACE', 'Y']; 'none' -> [].
const list = (s) => (s.toLowerCase() === 'none' ? [] : s.split(',').map((k) => k.trim()).filter(Boolean));
const STICK_DIRECTIONS = ['up', 'down', 'left', 'right'];
const { BBC_KEYS, ELECTRON_KEYS } = await import('../web/js/emu/keys.js');
const isAcornKey = (k) => BBC_KEYS[k] !== undefined || ELECTRON_KEYS[k] !== undefined || k === 'BREAK';
if (settings.model && !['bbc', 'electron'].includes(settings.model.toLowerCase())) fail(`Unknown model: ${settings.model}. Use bbc or electron.`);
if (settings.joystick && !['adc', 'firstbyte', 'none'].includes(settings.joystick.toLowerCase())) {
  fail(`Unknown joystick: ${settings.joystick}. Use adc, firstbyte (Electron) or none.`);
}
if (settings.tapespeed && !['fast', 'real'].includes(settings.tapespeed.toLowerCase())) fail(`Unknown tapespeed: ${settings.tapespeed}. Use fast or real.`);
for (const k of ['load', 'exec']) {
  if (settings[k] && !/^(&|\$|0x)?[0-9a-f]{1,4}$/i.test(settings[k])) fail(`${k} must be an address in hex, such as 1900.`);
}
if (settings.touchkeys) {
  const bad = list(settings.touchkeys).map((k) => k.toUpperCase()).filter((k) => !isAcornKey(k));
  if (bad.length) fail(`Unknown touch key: ${bad.join(', ')}. Use key names such as SPACE, RETURN, Y, N, ESCAPE, UP, SHIFT.`);
}
if (settings.touchstick) {
  const bad = list(settings.touchstick).filter((d) => !STICK_DIRECTIONS.includes(d.toLowerCase()));
  if (bad.length) fail(`Unknown touch stick direction: ${bad.join(', ')}. Use up, down, left, right, or none.`);
}
if (settings.touchfire) {
  // Each button is name or name:label; the name may itself be ':'.
  const bad = list(settings.touchfire).map((b) => (b.indexOf(':', 1) < 0 ? b : b.slice(0, b.indexOf(':', 1))))
    .filter((n) => n.toLowerCase() !== 'fire' && !STICK_DIRECTIONS.includes(n.toLowerCase()) && !isAcornKey(n.toUpperCase()));
  if (bad.length) {
    fail(`Unknown touch fire button: ${bad.join(', ')}. Use fire, up, down, left, right or a key name, optionally with :label (up:JUMP).`);
  }
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
if (!name) name = gameFile ? slug(path.basename(gameFile, path.extname(gameFile))) || 'game' : 'acornemu';

// The game is stored under the package name: web hosts and CDNs can trip over
// spaces and brackets in file names. The extension is kept for type detection.
const bundledName = gameFile ? (slug(name) || 'game') + path.extname(gameFile).toLowerCase() : null;

// Page options from the command line (and the bundled game), layered over web/config.js.
function gameConfig() {
  const flag = (v) => !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
  const game = bundledName ? { media: { file: 'games/' + bundledName } } : {};
  const hex = (v) => '&' + v.replace(/^(&|\$|0x)/i, '').toUpperCase();
  if (bundledName && (settings.load || settings.exec)) {
    if (settings.load) game.media.load = hex(settings.load);
    if (settings.exec) game.media.exec = hex(settings.exec);
  }
  if (settings.model) game.model = settings.model.toLowerCase();
  if (settings.swram !== undefined) game.swram = flag(settings.swram);
  if (settings.tapespeed) game.tapeSpeed = settings.tapespeed.toLowerCase();
  if (settings.title || settings.minimal !== undefined || settings.touchkeys !== undefined ||
      settings.touchstick !== undefined || settings.touchfire !== undefined || settings.touchslide !== undefined) {
    game.ui = {};
    if (settings.title) game.ui.title = settings.title;
    if (settings.minimal !== undefined) game.ui.minimal = flag(settings.minimal);
    if (settings.touchkeys !== undefined) game.ui.touchKeys = list(settings.touchkeys).map((k) => k.toUpperCase());
    if (settings.touchstick !== undefined) game.ui.touchStick = list(settings.touchstick).map((d) => d.toLowerCase());
    if (settings.touchfire !== undefined) game.ui.touchFire = list(settings.touchfire);
    if (settings.touchslide !== undefined) game.ui.touchSlide = flag(settings.touchslide);
  }
  if (settings.joykeys !== undefined || settings.joystick) {
    game.joystick = {};
    if (settings.joykeys !== undefined) game.joystick.keyboard = flag(settings.joykeys);
    if (settings.joystick) game.joystick.type = settings.joystick.toLowerCase();
  }
  if (settings.crt !== undefined || settings.filter !== undefined || settings.border) {
    game.video = {};
    if (settings.crt !== undefined) game.video.crt = flag(settings.crt);
    if (settings.filter !== undefined) game.video.filter = flag(settings.filter);
    if (settings.border) game.video.border = settings.border;
  }
  if (settings.autostart !== undefined) {
    game.autostart = ['0', '1', 'true', 'false'].includes(settings.autostart)
      ? flag(settings.autostart) : settings.autostart.replace(/\\r/g, '\r');
  }
  return game;
}

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(projectRoot, 'web');
const distRoot = path.join(projectRoot, 'dist');
const outDir = path.join(distRoot, name);
const zipFile = path.join(distRoot, `${name}-itch.zip`);

// Files that are only useful during development.
const EXCLUDE = [/^games[\\/]\.gitkeep$/, /\.map$/, /^roms[\\/]\.gitkeep$/, /^roms[\\/].*\.uef$/];

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else {
      const rel = path.relative(base, full);
      if (!EXCLUDE.some((re) => re.test(rel))) out.push(rel);
    }
  }
  return out;
}

// The ROMs aren't in the repository. The page runs without them (on
// AcornEmu's own small MOS), but discs and tapes made for the real machines
// need them.
const ROMS = ['bbc-os12.rom', 'basic2.rom', 'dfs12.rom', 'electron-os.rom'];
const missingRoms = ROMS.filter((n) => !fs.existsSync(path.join(src, 'roms', n)));
if (!noRoms && missingRoms.length) {
  console.warn(`Note: no ${missingRoms.join(', ')} in web/roms/: the package runs ${missingRoms.length === ROMS.length ? 'AcornEmu\'s own MOS' : 'without them'}. See README.md, "ROMs".`);
}

fs.rmSync(outDir, { recursive: true, force: true });
for (const rel of walk(src)) {
  const to = path.join(outDir, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(src, rel), to);
}
if (noRoms) for (const n of ROMS) fs.rmSync(path.join(outDir, 'roms', n), { force: true });
// The GPL goes with every copy.
fs.copyFileSync(path.join(projectRoot, 'LICENSE'), path.join(outDir, 'LICENSE'));

if (gameFile) {
  fs.mkdirSync(path.join(outDir, 'games'), { recursive: true });
  fs.copyFileSync(gameFile, path.join(outDir, 'games', bundledName));
  // A game given from web/games/ was already copied under its own name.
  if (path.relative(path.join(src, 'games'), path.dirname(gameFile)) === '' && path.basename(gameFile) !== bundledName) {
    fs.rmSync(path.join(outDir, 'games', path.basename(gameFile)));
  }
} else {
  // Game files left in web/games/ do nothing unless web/config.js points at them.
  const base = (await import(pathToFileURL(path.join(src, 'config.js')).href)).default;
  const m = base.media || {};
  const used = [m.file, m.disc, m.tape, m.program].filter(Boolean)
    .map((c) => path.basename(typeof c === 'string' ? c : c.url || ''));
  const unused = fs.readdirSync(path.join(src, 'games')).filter((f) => !f.startsWith('.') && !used.includes(f));
  if (unused.length) {
    console.warn(`Warning: web/config.js does not load ${unused.map((f) => 'games/' + f).join(', ')}.`);
    console.warn(`  Set media in web/config.js, or give the file: build.bat web\\games\\${unused[0]} title="..."`);
  }
}

if (gameFile || Object.keys(settings).length) {
  // Keep the project's config as the base and override it from the command line.
  fs.renameSync(path.join(outDir, 'config.js'), path.join(outDir, 'config.base.js'));
  fs.writeFileSync(path.join(outDir, 'config.js'),
    `// Generated by tools/build.mjs${gameFile ? ` for ${path.basename(gameFile)}` : ''}.\n` +
    `import base from './config.base.js';\n\n` +
    `const game = ${JSON.stringify(gameConfig(), null, 2)};\n\n` +
    `const merged = { ...base, ...game };\n` +
    `for (const k of ['ui', 'joystick', 'video']) {\n` +
    `  if (game[k]) merged[k] = { ...(base[k] || {}), ...game[k] };\n` +
    `}\n\n` +
    `export default merged;\n`);
}

if (release) await minify(outDir);

const files = walk(outDir).sort();

// --- minimal ZIP writer (deflate) ---
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const now = new Date();
const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

const locals = [];
const centrals = [];
let offset = 0;
for (const rel of files) {
  const data = fs.readFileSync(path.join(outDir, rel));
  const zname = Buffer.from(rel.split(path.sep).join('/'));
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  const store = deflated.length >= data.length;
  const body = store ? data : deflated;
  const crc = crc32(data);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034B50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);           // UTF-8 names
  local.writeUInt16LE(store ? 0 : 8, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(zname.length, 26);
  locals.push(local, zname, body);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014B50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(store ? 0 : 8, 10);
  central.writeUInt16LE(dosTime, 12);
  central.writeUInt16LE(dosDate, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(zname.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, zname);

  offset += 30 + zname.length + body.length;
}
const centralBuf = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054B50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
fs.mkdirSync(distRoot, { recursive: true });
fs.writeFileSync(zipFile, Buffer.concat([...locals, centralBuf, end]));

const kb = (fs.statSync(zipFile).size / 1024).toFixed(0);
console.log(`Built ${path.relative(projectRoot, outDir)}/ (${files.length} files)`);
console.log(`itch.io package: ${path.relative(projectRoot, zipFile)} (${kb} KB)`);

// --- release: minify everything in place -------------------------------------
// Each file keeps its name and imports, so the module layout (and the audio
// worklet's URL) is unchanged. esbuild is only needed for --release builds.
async function minify(dir) {
  let esbuild;
  try {
    esbuild = await import('esbuild');
  } catch {
    console.error('--release needs esbuild: run "npm install" in the project folder first.');
    process.exit(1);
  }
  let before = 0, after = 0;
  for (const rel of walk(dir)) {
    const full = path.join(dir, rel);
    const ext = path.extname(rel).toLowerCase();
    if (!['.js', '.mjs', '.css', '.html'].includes(ext)) continue;
    const src = fs.readFileSync(full, 'utf8');
    let out;
    if (ext === '.html') {
      out = minifyHtml(src, esbuild);
    } else if (ext === '.css') {
      out = copyrightOf(src) + esbuild.transformSync(src, { loader: 'css', minify: true, legalComments: 'none' }).code;
    } else {
      out = copyrightOf(src) + esbuild.transformSync(minifyGlsl(src), {
        loader: 'js', format: 'esm', minify: true, target: 'es2020', legalComments: 'none',
      }).code;
    }
    fs.writeFileSync(full, out);
    before += Buffer.byteLength(src);
    after += Buffer.byteLength(out);
  }
  console.log(`Release: minified ${(before / 1024).toFixed(0)} KB of code to ${(after / 1024).toFixed(0)} KB`);
}

// Shaders live in template literals, which esbuild leaves alone. Compact the
// ones that are clearly GLSL (they start with a precision or attribute
// declaration): drop comments and collapse whitespace around punctuation.
function minifyGlsl(code) {
  return code.replace(/`(\s*(?:precision|attribute) [^`]*)`/g, (m, body) => {
    if (body.includes('${')) return m;
    const compact = body
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
      .replace(/[ \t]*([{}();,=+\-*/<>?:&|!])[ \t]*/g, '$1')
      .replace(/\n(?!#)/g, ' ');
    return '`' + compact + '`';
  });
}

// A file's copyright notice (the comment at its top, up to the first empty
// line, when it names a copyright), to put before the minified code.
function copyrightOf(code) {
  const css = /^\/\*[\s\S]*?\*\//.exec(code);
  if (css) return /Copyright/.test(css[0]) ? css[0] + '\n' : '';
  const lines = [];
  for (const line of code.split(/\r?\n/)) {
    if (!/^\/\/ \S/.test(line)) break;
    lines.push(line);
  }
  return lines.some((l) => /Copyright/.test(l)) ? lines.join('\n') + '\n' : '';
}

// Strip comments (but the copyright) and indentation; inline scripts and
// styles are minified too.
function minifyHtml(html, esbuild) {
  return html
    .replace(/<!--[\s\S]*?-->/g, (c) => (/Copyright/.test(c) ? c : ''))
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/g, (m, open, body, close) => {
      if (!body.trim()) return m;
      const code = esbuild.transformSync(body, {
        loader: 'js', format: open.includes('module') ? 'esm' : undefined, minify: true, target: 'es2020',
      }).code.trim();
      return open + code + close;
    })
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/g, (m, open, body, close) =>
      open + esbuild.transformSync(body, { loader: 'css', minify: true }).code.trim() + close)
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

