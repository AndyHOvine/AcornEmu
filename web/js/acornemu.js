// AcornEmu: BBC Micro Model B and Acorn Electron emulator for the browser.
// Public entry point.
//
//   import { AcornEmu } from './js/acornemu.js';
//   const emu = await AcornEmu.create(document.getElementById('acornemu'), { ...options });
//
// See README.md for all options. The page and its parts come from PetEmu and
// C64Emu.

import { Acorn, FB_W, FB_H, PALETTE } from './emu/acorn.js';
import { expand } from './emu/media.js';
import { Renderer, CRT_DEFAULTS } from './host/renderer.js';
import { FILTER_DEFAULTS } from './host/crtfilter.js';
import { Audio } from './host/audio.js';
import { Input, DEFAULT_JOY_KEYS } from './host/input.js';
import { createUi } from './host/ui.js';
import { SaveStates } from './host/savestates.js';

export const DEFAULTS = {
  romPath: 'roms/',
  // false: always run AcornEmu's own small MOS, even when the ROMs are there
  roms: true,
  model: 'bbc',
  media: {},
  autostart: true,
  type: '',
  swram: true,
  tapeSpeed: 'fast',
  warp: { tape: true },
  joystick: { type: 'adc', keyboard: false, keys: DEFAULT_JOY_KEYS, gamepad: true, buttons: {} },
  keyboardMap: 'symbolic',
  video: { crt: true, filter: true, border: 'normal', aspect: 'tv', integerScale: false },
  audio: { volume: 0.7, muted: false },
  ui: {
    toolbar: true, settings: true, minimal: false, clickToStart: true, touchControls: 'auto',
    title: 'AcornEmu', allowFileDrop: true, touchKeys: ['RETURN', 'SPACE', 'ESCAPE', 'Y', 'N'],
    touchStick: ['up', 'down', 'left', 'right'], touchFire: ['fire'], touchSlide: false,
    saveStates: true,
  },
  hotkeys: { joystickToggle: 'F9', warp: 'F10', fullscreen: 'F11', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' },
  persist: true,
  persistShared: true,
  urlParams: true,
};

// The ROM files, all optional (see README.md, "ROMs"): without the MOS the
// machine runs AcornEmu's own small MOS.
const ROM_FILES = { bbcOs: 'bbc-os12.rom', basic: 'basic2.rom', dfs: 'dfs12.rom', elkOs: 'electron-os.rom' };

const PREF_KEYS = ['crt', 'filter', 'joyKeyMap', 'border', 'aspect', 'integerScale', 'volume', 'muted', 'joyKeys', 'keyboardMap',
  'touchSlide', 'touchLayout'];

// Player choices kept for every page that uses AcornEmu on the same site. On
// itch.io all HTML games are served from one origin, so these follow the
// player from game to game. Everything else (joystick key bindings, touch
// control layout) is per page.
const SHARED_PREF_KEYS = ['crt', 'filter', 'border', 'aspect', 'integerScale', 'volume', 'muted', 'joyKeys', 'keyboardMap'];
const SHARED_PREFS_KEY = 'acornemu:shared';

function merge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

// The bytes at a URL, or null when they can't be had.
async function fetchOptional(url) {
  try { return await fetchBytes(url); } catch { return null; }
}

// Content fingerprint (FNV-1a and length) that tells games apart.
function fingerprint(bytes) {
  let h = 0x811C9DC5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}

function fileName(url) {
  return decodeURIComponent(String(url).split(/[?#]/)[0].split('/').pop());
}

// 'RETURN,SPACE,Y' -> ['RETURN', 'SPACE', 'Y']; 'none' or nothing -> no touch keys.
// Also used for touchstick (left,right) and touchfire (up:JUMP,fire).
function touchKeyList(s) {
  return s.toLowerCase() === 'none' ? [] : s.split(',').map((k) => k.trim()).filter(Boolean);
}

const modelOf = (v) => (/^(electron|elk)$/i.test(String(v)) ? 'electron' : 'bbc');

// 4096 or '&1900' or '$1900' or '0x1900' -> a number
function addrOf(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  const n = /^[&$]/.test(s) ? parseInt(s.slice(1), 16) : Number(s);
  return Number.isFinite(n) ? n : fallback;
}

// Options from the page URL, handy for local testing (?disc=games/x.ssd&model=electron).
function urlOptions() {
  const p = new URLSearchParams(location.search);
  const o = {};
  const media = {};
  for (const k of ['file', 'disc', 'tape', 'program', 'load', 'exec']) if (p.has(k)) media[k] = p.get(k);
  if (Object.keys(media).length) o.media = media;
  if (p.has('model')) o.model = p.get('model');
  if (p.has('roms')) o.roms = p.get('roms') !== '0';
  if (p.has('tapespeed')) o.tapeSpeed = p.get('tapespeed');
  if (p.has('crt') || p.has('filter') || p.has('border')) {
    o.video = {};
    if (p.has('crt')) o.video.crt = p.get('crt') !== '0';
    if (p.has('filter')) o.video.filter = p.get('filter') !== '0';
    if (p.has('border')) o.video.border = p.get('border');
  }
  if (p.has('title') || p.has('minimal') || p.has('touchkeys') || p.has('touchstick') || p.has('touchfire') || p.has('touchslide')) {
    o.ui = {};
    if (p.has('title')) o.ui.title = p.get('title');
    if (p.has('minimal')) o.ui.minimal = p.get('minimal') !== '0';
    if (p.has('touchkeys')) o.ui.touchKeys = touchKeyList(p.get('touchkeys'));
    if (p.has('touchstick')) o.ui.touchStick = touchKeyList(p.get('touchstick'));
    if (p.has('touchfire')) o.ui.touchFire = touchKeyList(p.get('touchfire'));
    if (p.has('touchslide')) o.ui.touchSlide = p.get('touchslide') !== '0';
  }
  if (p.has('joykeys') || p.has('joystick')) {
    o.joystick = {};
    if (p.has('joykeys')) o.joystick.keyboard = p.get('joykeys') !== '0';
    if (p.has('joystick')) o.joystick.type = p.get('joystick');
  }
  if (p.has('autostart')) o.autostart = p.get('autostart') === '0' ? false : p.get('autostart') === '1' ? true : p.get('autostart');
  return o;
}

export class AcornEmu {
  static async create(container, options = {}) {
    const e = new AcornEmu(container, options);
    await e.init();
    return e;
  }

  constructor(container, options) {
    let opts = merge(DEFAULTS, options);
    if (opts.urlParams) {
      const fromUrl = urlOptions();
      opts = merge(opts, fromUrl);
      // Media given in the URL replaces the configured media rather than adding to it.
      if (fromUrl.media) opts.media = fromUrl.media;
    }
    this.opts = opts;
    this.container = container;
    this.prefsKey = 'acornemu:' + location.pathname;
    this.prefs = this.loadPrefs();
    this.touchSlide = !!this.pref('touchSlide', opts.ui.touchSlide);
    this.paused = false;
    this.warp = false;
    this.started = false;
    // the disc, tape or program: { name, type ('ssd', 'dsd', 'uef' or 'bin'), data, load, exec }
    this.media = null;
    this.mediaIds = new WeakMap();
    this.states = new SaveStates();
    this.quickSlot = 1;
    this.listeners = {};
  }

  // --- preferences -----------------------------------------------------------

  isShared(key) {
    return this.opts.persistShared && SHARED_PREF_KEYS.includes(key);
  }

  loadPrefs() {
    if (!this.opts.persist) return {};
    const read = (k) => {
      try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; }
    };
    const page = read(this.prefsKey), shared = read(SHARED_PREFS_KEY);
    const prefs = {};
    for (const [k, v] of Object.entries(page)) if (!this.isShared(k)) prefs[k] = v;
    for (const [k, v] of Object.entries(shared)) if (this.isShared(k)) prefs[k] = v;
    return prefs;
  }

  savePref(key, value) {
    this.prefs[key] = value;
    if (!this.opts.persist) return;
    const store = this.isShared(key) ? SHARED_PREFS_KEY : this.prefsKey;
    try {
      const saved = JSON.parse(localStorage.getItem(store)) || {};
      if (value === undefined) delete saved[key]; else saved[key] = value;
      localStorage.setItem(store, JSON.stringify(saved));
    } catch { /* storage unavailable (private mode, blocked cookies) */ }
  }

  pref(key, fallback) {
    return PREF_KEYS.includes(key) && this.prefs[key] !== undefined ? this.prefs[key] : fallback;
  }

  // --- setup -------------------------------------------------------------------

  async init() {
    const o = this.opts;
    this.ui = createUi(this, this.container);
    this.ui.message('Loading…');
    const rp = o.romPath.endsWith('/') ? o.romPath : o.romPath + '/';
    // The ROMs aren't part of AcornEmu: whoever sets up the page may supply
    // them. Without them the machine runs AcornEmu's own small MOS.
    this.romFiles = {};
    if (o.roms !== false) {
      const names = Object.keys(ROM_FILES);
      const got = await Promise.all(names.map((k) => fetchOptional(rp + ROM_FILES[k])));
      names.forEach((k, i) => { this.romFiles[k] = got[i]; });
    }

    const crtPref = this.pref('crt', null);
    const videoCrt = typeof o.video.crt === 'object' ? o.video.crt : { enabled: !!o.video.crt };
    const videoFilter = typeof o.video.filter === 'object' ? o.video.filter : { enabled: !!o.video.filter };
    this.renderer = new Renderer(this.ui.canvas);
    this.renderer.configure({
      border: this.pref('border', o.video.border),
      aspect: this.pref('aspect', o.video.aspect),
      integerScale: this.pref('integerScale', o.video.integerScale),
      crt: { ...CRT_DEFAULTS, ...videoCrt, ...(crtPref || {}) },
      filter: { ...FILTER_DEFAULTS, ...videoFilter, ...(this.pref('filter', null) || {}) },
    });

    this.audio = new Audio();
    this.audio.setVolume(this.pref('volume', o.audio.volume));
    this.audio.setMuted(this.pref('muted', o.audio.muted));
    this.audio.onReady = (rate) => { if (this.machine) this.machine.sound.setSampleRate(rate); };

    this.input = new Input(null, {
      keyboardMap: this.pref('keyboardMap', o.keyboardMap),
      joyKeys: this.pref('joyKeys', o.joystick.keyboard),
      joyKeyMap: this.pref('joyKeyMap', o.joystick.keys),
      gamepad: o.joystick.gamepad,
      gamepadButtons: o.joystick.buttons,
    });
    this.setupHotkeys();

    this.model = modelOf(o.model);
    this.joystick = o.joystick.type || 'adc';
    this.swram = o.swram !== false;
    this.tapeSpeed = o.tapeSpeed === 'real' ? 'real' : 'fast';
    try {
      await this.loadConfiguredMedia();
    } catch (e) {
      console.error(e);
      this.ui.message(String(e.message || e), 6000);
    }
    this.boot();

    this.input.attach(window);
    this.ui.attachInput();
    this.ui.resize();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.audio.suspend(); else { this.audio.resume(); this.lastTime = 0; }
    });

    if (!o.ui.clickToStart) this.start();
    else this.ui.showStart();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  // The ROMs for the current model: { os, basic, dfs } (os null: the stub MOS).
  get roms() { return this.romsFor(this.model); }

  romsFor(model) {
    const f = this.romFiles;
    const os = model === 'electron' ? f.elkOs : f.bbcOs;
    return os ? { os, basic: f.basic || null, dfs: model === 'bbc' ? f.dfs || null : null } : { os: null, basic: null, dfs: null };
  }

  get hasRoms() { return !!this.roms.os; }

  setupHotkeys() {
    const h = this.opts.hotkeys, hk = this.input.hotkeys;
    if (h.joystickToggle) hk[h.joystickToggle] = () => this.setJoystickKeys(!this.input.joyKeysEnabled);
    // The minimal view leaves out warp and reset, hotkeys included.
    const minimal = this.opts.ui.minimal;
    if (h.warp && !minimal) hk[h.warp] = () => this.setWarp(!this.warp);
    if (h.fullscreen) hk[h.fullscreen] = () => this.ui.toggleFullscreen();
    if (h.reset && !minimal) hk[h.reset] = () => this.reset();
    if (this.opts.ui.saveStates) {
      if (h.saveState) hk[h.saveState] = () => this.saveState(this.quickSlot);
      if (h.loadState) hk[h.loadState] = () => this.loadState(this.quickSlot);
    }
  }

  // Called from the first user gesture: enables audio and starts emulation.
  async start() {
    if (this.started) return;
    this.started = true;
    this.ui.hideStart();
    try { await this.audio.start(); } catch (e) { console.warn(e); }
  }

  // --- media -----------------------------------------------------------------------

  async loadConfiguredMedia() {
    const m = this.opts.media || {};
    // A disc, tape or ZIP (its type found from the name and bytes), or a
    // program file with its load and run addresses.
    if (m.file) this.addFile(fileName(m.file), await fetchBytes(m.file));
    if (m.disc) this.addFile(fileName(m.disc), await fetchBytes(m.disc));
    if (m.tape) this.addFile(fileName(m.tape), await fetchBytes(m.tape), 'uef');
    if (m.program) this.addFile(fileName(m.program), await fetchBytes(m.program), 'bin');
  }

  // Make a file the current media. Returns its type ('ssd', 'dsd', 'uef' or 'bin').
  addFile(name, bytes, forceType) {
    const items = forceType ? [{ name, type: forceType, data: bytes }] : expand(name, bytes);
    if (!items.length) throw new Error(`Unrecognised file: ${name} (AcornEmu takes .ssd and .dsd discs, .uef tapes and .bin programs, or a .zip of one)`);
    // a ZIP's first disc, else its first tape
    const it = items.find((i) => i.type === 'ssd' || i.type === 'dsd') || items[0];
    const m = this.opts.media || {};
    this.media = { name: it.name, type: it.type, data: it.data, load: addrOf(m.load, 0x1900), exec: addrOf(m.exec, addrOf(m.load, 0x1900)) };
    this.mediaIds.set(this.media, fingerprint(it.data));
    return it.type;
  }

  // Load a user-supplied File (drag and drop / file picker) and run it.
  // With run = false the disc or tape is only put in (the machine starts
  // without running it).
  async loadFile(file, { run = true } = {}) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      this.addFile(file.name, bytes);
    } catch (e) {
      this.ui.message(String(e.message || e), 4000);
      return;
    }
    if (run) {
      this.ui.message(`Loaded ${file.name}`, 2500);
      this.boot();
    } else {
      this.boot({ autostart: false, typeText: false });
      this.ui.message(this.media.type === 'uef' ? `${file.name} is in: type CHAIN""` : `${file.name} is in`, 4000);
    }
    this.start();
  }

  // Put the current disc or tape in without running it (a program file waits).
  insertMedia() {
    const m = this.machine, md = this.media;
    if (!md) return;
    if (md.type === 'uef') m.insertTape(md.data);
    else if (md.type === 'ssd' || md.type === 'dsd') m.insertDisc(md.data, md.type === 'dsd' ? 2 : 1);
  }

  // --- machine lifecycle ----------------------------------------------------------

  newMachine(model = this.model) {
    return new Acorn({
      model,
      roms: this.romsFor(model),
      joystick: this.joystick,
      swram: this.swram ? [4, 5, 6, 7] : [],
      sampleRate: this.audio.sampleRate,
      tapeSpeed: this.tapeSpeed,
    });
  }

  // Build a fresh machine for the current media and options, then autostart.
  boot({ autostart = true, typeText = true } = {}) {
    const o = this.opts;
    const m = this.newMachine();
    this.machine = m;
    this.input.setMachine(m);
    this.audio.clear();
    this.lastTime = 0;
    this.acc = 0;
    if (autostart) this.planAutostart();
    else {
      this.insertMedia();
      if (typeText && o.type) m.typeText(o.type);
    }
    this.ui.update();
    this.ui.refreshPanel();
    this.emit('boot', m);
  }

  planAutostart() {
    const o = this.opts, m = this.machine, md = this.media;
    if (md && o.autostart !== false) {
      if (md.type === 'bin') m.injectProgram(md.data, md.load, md.exec);
      else m.autoRun(md.data, md.name);
    } else if (md) {
      this.insertMedia();
    }
    // a string autostart is typed once the machine is ready
    if (typeof o.autostart === 'string') m.onReady(() => m.typeText(o.autostart));
    if (o.type) m.typeText(o.type);
  }

  // Restart the current program (or power on if nothing is loaded).
  reset() {
    this.boot();
    this.ui.message('Reset', 1200);
  }

  // Press BREAK: the program restarts as the machine would (memory kept).
  breakKey() {
    this.machine.reset();
    this.ui.message('BREAK', 1200);
  }

  // Take the disc, tape or program out, then power on.
  unload() {
    const had = !!this.media;
    this.media = null;
    this.boot({ autostart: false, typeText: false });
    this.ui.message(had ? 'Unloaded' : 'Nothing loaded', 2000);
  }

  // Power on without running the program, keeping it in.
  resetToBasic() {
    this.boot({ autostart: false });
  }

  // 'bbc' or 'electron': restarts the program on the other machine.
  setModel(model) {
    this.model = modelOf(model);
    if (this.model === 'bbc' && this.joystick === 'firstbyte') this.joystick = 'adc';
    this.boot();
  }

  // 'adc', 'firstbyte' (Electron) or 'none'. Restarts.
  setJoystickType(type) {
    this.joystick = type;
    this.boot();
  }

  // Sideways RAM in slots 4-7 or none. Restarts.
  setSwram(on) {
    this.swram = !!on;
    this.boot();
  }

  // 'fast' or 'real'. Takes effect at once.
  setTapeSpeed(speed) {
    this.tapeSpeed = speed === 'real' ? 'real' : 'fast';
    if (this.machine) this.machine.tape.fast = this.tapeSpeed === 'fast';
  }

  setJoystickKeys(on) {
    this.input.setJoyKeysEnabled(!!on);
    this.savePref('joyKeys', !!on);
    this.ui.message(on ? 'Cursor keys: joystick' : 'Cursor keys: cursor', 1500);
    this.ui.update();
  }

  // Bind a key to a joystick direction ('up', 'down', 'left', 'right' or 'fire')
  // as its primary (slot 0) or secondary (slot 1) key; null clears the slot.
  setJoystickKey(dir, code, slot = 0) {
    const map = {};
    for (const [d, codes] of Object.entries(this.input.joyKeyConfig)) {
      map[d] = [].concat(codes).filter((c) => c !== code);
    }
    const pair = [].concat(this.input.joyKeyConfig[dir] || []).slice(0, 2);
    pair[slot] = code;
    map[dir] = pair.filter((c, i) => c && (c !== code || i === slot));
    this.input.setJoyKeys(map);
    this.savePref('joyKeyMap', map);
  }

  // Back to the keys from the page's configuration.
  resetJoystickKeys() {
    this.input.setJoyKeys(this.opts.joystick.keys);
    this.savePref('joyKeyMap', undefined);
  }

  // Touch screens: whether a finger sliding onto the stick or a fire button takes it.
  setTouchSlide(on) {
    this.touchSlide = !!on;
    this.savePref('touchSlide', this.touchSlide);
    this.ui.message(on ? 'Slide onto buttons ON' : 'Slide onto buttons OFF', 1500);
    this.ui.update();
  }

  setWarp(on) {
    this.warp = !!on;
    this.ui.message(on ? 'Warp ON' : 'Warp OFF', 1200);
    this.ui.update();
  }

  setVideo(opts) {
    this.renderer.configure(opts);
    for (const k of ['border', 'aspect', 'integerScale']) if (opts[k] !== undefined) this.savePref(k, opts[k]);
    // Only what the player changed is stored, so another game's own CRT look
    // (from its config) is kept apart from the settings the player touched.
    const changed = (v) => (typeof v === 'object' ? v : { enabled: !!v });
    if (opts.crt !== undefined) this.savePref('crt', { ...(this.prefs.crt || {}), ...changed(opts.crt) });
    if (opts.filter !== undefined) this.savePref('filter', { ...(this.prefs.filter || {}), ...changed(opts.filter) });
    if (this.machine) this.draw();
    this.ui.update();
  }

  setVolume(v) { this.audio.setVolume(v); this.savePref('volume', this.audio.volume); }
  setMuted(m) { this.audio.setMuted(m); this.savePref('muted', !!m); this.ui.update(); }

  setKeyboardMap(map) { this.input.keyboardMap = map; this.savePref('keyboardMap', map); }

  pause(p = true) { this.paused = p; if (p) this.audio.suspend(); else { this.audio.resume(); this.lastTime = 0; } this.ui.update(); }

  typeText(text) { this.machine.typeText(text); }

  on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  emit(ev, ...args) { for (const fn of this.listeners[ev] || []) fn(...args); }

  // --- save states -------------------------------------------------------------------
  // Four slots per game, kept in the browser. A game is identified by the
  // contents of its file, so each one has its own slots wherever it is hosted.

  gameId() {
    const md = this.media;
    return (md ? this.mediaIds.get(md) || 'x' : 'none') + ':' + this.model;
  }

  listStates() { return this.states.list(this.gameId()); }

  async saveState(slot) {
    try {
      const state = this.machine.saveState();
      await this.states.save(this.gameId(), slot, { time: Date.now(), thumb: this.thumbnail() }, state);
      this.quickSlot = slot;
      this.ui.message(`Saved to slot ${slot}`, 1500);
    } catch (e) {
      console.error(e);
      this.ui.message(`Could not save: ${e.message || e}`, 4000);
    }
    this.ui.refreshStates();
  }

  async loadState(slot) {
    try {
      const state = await this.states.load(this.gameId(), slot);
      if (!state) { this.ui.message(`Slot ${slot} is empty`, 1500); return false; }
      this.restoreState(state);
      this.quickSlot = slot;
      this.ui.message(`Loaded slot ${slot}`, 1500);
      return true;
    } catch (e) {
      console.error(e);
      this.ui.message(`Could not load: ${e.message || e}`, 4000);
      return false;
    } finally {
      this.ui.refreshStates();
    }
  }

  async deleteState(slot) {
    try { await this.states.remove(this.gameId(), slot); } catch (e) { console.error(e); }
    this.ui.refreshStates();
  }

  // A machine built from a state replaces the running one only once it has
  // loaded, so a bad state leaves the game running.
  restoreState(state) {
    const m = this.newMachine(state.model);
    m.loadState(state);
    this.model = state.model;
    this.machine = m;
    this.input.setMachine(m);
    this.audio.clear();
    this.lastTime = 0;
    this.acc = 0;
    this.draw();
    this.ui.update();
    this.ui.refreshPanel();
    this.emit('boot', m);
  }

  // Small picture of the screen for the slot list.
  thumbnail() {
    const fb = this.machine.fb, r = this.renderer, c = r.crop;
    const src = document.createElement('canvas');
    src.width = c.w; src.height = c.h;
    const img = src.getContext('2d').createImageData(c.w, c.h);
    for (let y = 0, o = 0; y < c.h; y++) {
      for (let x = 0; x < c.w; x++) {
        const p = PALETTE[fb[(c.y + y) * FB_W + c.x + x] & 7];
        img.data[o++] = p[0]; img.data[o++] = p[1]; img.data[o++] = p[2]; img.data[o++] = 255;
      }
    }
    src.getContext('2d').putImageData(img, 0, 0);
    const out = document.createElement('canvas');
    out.height = 96;
    out.width = Math.round(96 * r.displayAspect);
    out.getContext('2d').drawImage(src, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  // --- main loop ---------------------------------------------------------------------

  draw() {
    const m = this.machine;
    this.renderer.draw(m.fb, FB_W, FB_H, m.display);
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    const m = this.machine;
    if (!m || this.paused || document.hidden) return;
    this.input.pollGamepads();
    if (!this.lastTime) this.lastTime = now;
    const dt = Math.min(now - this.lastTime, 100);
    this.lastTime = now;

    const frameMs = (1000 * m.cyclesPerFrame) / m.clock;
    // warp while the tape motor runs (the tape loads at once) or the player asks
    const warp = this.warp || (this.opts.warp.tape && this.started && m.busy);
    let ran = 0;
    if (warp) {
      m.sound.enabled = false;
      const t0 = performance.now();
      do { this.input.service(); m.runFrame(); ran++; } while (performance.now() - t0 < 14);
      this.acc = 0;
      this.audio.clear();
      m.sound.take();
    } else {
      m.sound.enabled = this.started && this.audio.ready;
      this.acc += dt;
      while (this.acc >= frameMs && ran < 4) {
        m.sound.setRateTrim(this.audio.trim(this.audio.sampleRate * 0.06));
        this.input.service();
        m.runFrame();
        this.acc -= frameMs;
        ran++;
      }
      if (ran === 4) this.acc = 0;
      const samples = m.sound.take();
      if (m.sound.enabled) this.audio.push(samples);
    }
    if (m.messages.length) {
      for (const t of m.messages) console.warn(t);
      this.ui.message(m.messages[m.messages.length - 1], 4000);
      m.messages.length = 0;
    }
    if (ran) {
      this.draw();
      this.ui.tick(warp);
    }
  }
}

export default AcornEmu;
