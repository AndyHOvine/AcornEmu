// PC keyboard / gamepad -> the BBC Micro's or Electron's keyboard, and the
// joystick (from C64Emu, by way of Viccy H20 and PetEmu).
//
// Letters and digits go by position; other characters by what the PC key
// types, with SHIFT pressed or let go as the Acorn keyboard needs. With the
// keyboard joystick on (F9), the cursor keys and Ctrl are the joystick (see
// Acorn.setJoystick).

import { JOY } from '../emu/acorn.js';

// Keys mapped by physical code regardless of layout. A key the machine lacks
// (the Electron has no f keys) does nothing.
const SPECIAL = {
  Enter: ['RETURN'], NumpadEnter: ['RETURN'],
  Backspace: ['DELETE'], Delete: ['DELETE'],
  Escape: ['ESCAPE'],
  Tab: ['TAB'],
  ControlLeft: ['CTRL'], ControlRight: ['CTRL'],
  CapsLock: ['CAPSLOCK'],
  End: ['COPY'],
  Space: ['SPACE'],
  ArrowDown: ['DOWN'], ArrowUp: ['UP'], ArrowRight: ['RIGHT'], ArrowLeft: ['LEFT'],
  Insert: ['F0'], F1: ['F1'], F2: ['F2'], F3: ['F3'], F4: ['F4'], F5: ['F5'], F6: ['F6'], F7: ['F7'], F8: ['F8'],
  F12: ['BREAK'],
};

export const DEFAULT_JOY_KEYS = {
  up: ['ArrowUp'],
  down: ['ArrowDown'],
  left: ['ArrowLeft'],
  right: ['ArrowRight'],
  fire: ['ControlLeft', 'ControlRight', 'AltRight'],
};

const JOY_BITS = {
  up: JOY.UP, down: JOY.DOWN, left: JOY.LEFT, right: JOY.RIGHT, fire: JOY.FIRE,
  upleft: JOY.UP | JOY.LEFT, upright: JOY.UP | JOY.RIGHT,
  downleft: JOY.DOWN | JOY.LEFT, downright: JOY.DOWN | JOY.RIGHT,
};

// Short readable name for a KeyboardEvent.code.
export function keyLabel(code) {
  const names = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space',
    ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
    AltLeft: 'Left Alt', AltRight: 'Right Alt', Enter: 'Enter', NumpadEnter: 'Num Enter',
    // UK keyboards have \ beside left Shift (IntlBackslash); US ones above Enter.
    IntlBackslash: '\\', Backslash: '\\ (US)',
  };
  if (names[code]) return names[code];
  let m = /^Key([A-Z])$/.exec(code) || /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^Numpad(.+)$/.exec(code);
  if (m) return 'Num ' + m[1];
  return code;
}

export class Input {
  constructor(machine, opts = {}) {
    this.machine = machine;
    this.keyboardMap = opts.keyboardMap || 'symbolic';
    this.joyKeysEnabled = !!opts.joyKeys;
    // kept for C64Emu's interface: there is one joystick
    this.joyPort = 1;
    this.setJoyKeys(opts.joyKeyMap || DEFAULT_JOY_KEYS);
    this.gamepadEnabled = opts.gamepad !== false;
    this.gamepadButtons = opts.gamepadButtons || {};
    this.swapFire = false;
    this.pressed = new Map();     // code -> { keys, shift }
    this.joyKeyBits = 0;
    this.joyPadBits = 0;
    this.joyTouchBits = 0;
    this.padKeys = new Set();
    this.physShift = { L: false, R: false };
    this.applied = { L: false, R: false };
    this.hotkeys = {};
    this.enabled = true;
    // Typed keys are scheduled in emulated time. The MOS's keyboard scan
    // (100 times a second) reports one key at a time and needs to see a key
    // released before the same key counts again, so each press is held for
    // at least one scan and followed by at least one scan with no new key.
    // This keeps fast typing intact even when frames run in bursts.
    this.holdCycles = 0;
    this.gapCycles = 0;
    this.queue = [];        // pending { at, down, entry }, sorted by time
    this.active = [];       // entries currently applied to the matrix, oldest first
    this.nextFree = 0;      // earliest cycle the next typed key may go down
    this.joyDelayed = [];   // joystick releases held back: { joy, at }
  }

  setMachine(m) {
    this.machine = m;
    this.applied = { L: false, R: false };
    this.pressed.clear();
    this.queue = [];
    this.active = [];
    this.joyDelayed = [];
    this.nextFree = 0;
    // 20ms covers one scan of the keyboard at 50 or 60 Hz.
    this.holdCycles = m ? Math.ceil(m.clock / 50) : 0;
    this.gapCycles = this.holdCycles;
  }

  schedule(at, down, entry) {
    const a = { at, down, entry };
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1].at > at) i--;
    this.queue.splice(i, 0, a);
    this.service();
  }

  // Apply scheduled key changes that are due. Called between frames.
  service() {
    const now = this.machine.cycles;
    let changed = false;
    while (this.queue.length && this.queue[0].at <= now) {
      const { down, entry } = this.queue.shift();
      for (const k of entry.keys) this.machine.key(k, down);
      if (down) this.active.push(entry);
      else this.active = this.active.filter((e) => e !== entry);
      changed = true;
    }
    if (this.joyDelayed.length && this.joyDelayed.some((d) => d.at <= now)) {
      this.joyDelayed = this.joyDelayed.filter((d) => d.at > now);
      this.updateJoyKeys();
    }
    if (changed) this.updateShift();
  }

  setJoyKeys(map) {
    this.joyKeyConfig = map;
    this.joyKeyMap = new Map();
    for (const [dir, codes] of Object.entries(map)) {
      for (const c of [].concat(codes)) this.joyKeyMap.set(c, JOY_BITS[dir] || 0);
    }
  }

  attach(target = window) {
    this.target = target;
    this.onDown = (e) => this.keyDown(e);
    this.onUp = (e) => this.keyUp(e);
    this.onBlur = () => this.releaseAll();
    target.addEventListener('keydown', this.onDown);
    target.addEventListener('keyup', this.onUp);
    window.addEventListener('blur', this.onBlur);
  }

  keyDown(e) {
    if (!this.enabled) return;
    const hk = (e.shiftKey && this.hotkeys['Shift+' + e.code]) || this.hotkeys[e.code];
    if (hk && !e.repeat) { e.preventDefault(); hk(); return; }
    if (e.metaKey) return;
    if (this.joyKeysEnabled && this.joyKeyMap.has(e.code)) {
      e.preventDefault();
      if (!this.pressed.has(e.code)) {
        this.pressed.set(e.code, { joy: this.joyKeyMap.get(e.code), at: this.machine.cycles });
        this.updateJoyKeys();
      }
      return;
    }
    if (e.ctrlKey && (e.code === 'KeyV' || e.code === 'KeyC')) return; // allow paste/copy shortcuts
    if (this.pressed.has(e.code)) { e.preventDefault(); return; }
    const m = this.resolve(e);
    if (!m) return;
    e.preventDefault();
    this.pressed.set(e.code, m);
    if (m.phys) {
      this.physShift[m.phys] = true;
      this.updateShift();
      return;
    }
    const at = Math.max(this.machine.cycles, this.nextFree);
    m.downAt = at;
    this.nextFree = at + this.holdCycles + this.gapCycles;
    this.schedule(at, true, m);
  }

  keyUp(e) {
    const m = this.pressed.get(e.code);
    if (!m) return;
    e.preventDefault();
    this.pressed.delete(e.code);
    const now = this.machine.cycles;
    if (m.joy !== undefined) {
      // Hold short joystick taps for two frames so games polling once a frame see them.
      const until = m.at + this.holdCycles * 2;
      if (now < until) this.joyDelayed.push({ joy: m.joy, at: until });
      this.updateJoyKeys();
      return;
    }
    if (m.phys) {
      this.physShift[m.phys] = false;
      this.updateShift();
      return;
    }
    this.schedule(Math.max(now, m.downAt + this.holdCycles), false, m);
  }

  releaseAll() {
    for (const e of this.active) for (const k of e.keys) this.machine.key(k, false);
    this.active = [];
    this.queue = [];
    this.joyDelayed = [];
    this.pressed.clear();
    this.physShift = { L: false, R: false };
    this.joyKeyBits = 0;
    this.updateShift();
    this.pushJoy();
  }

  // Work out which Acorn keys a PC key press means.
  resolve(e) {
    const code = e.code;
    const chars = this.machine.charKeys;
    const char = (c) => (chars[c] ? { keys: [chars[c][0]], shift: chars[c][1] } : null);
    if (code === 'ShiftLeft') return { keys: [], phys: 'L', shift: null };
    if (code === 'ShiftRight') return { keys: [], phys: 'R', shift: null };
    const sp = SPECIAL[code];
    if (sp) {
      const keys = sp.filter((k) => k !== '+shift');
      if (!this.machine.hasKey(keys[0])) return null;
      return { keys, shift: sp.includes('+shift') ? true : null };
    }
    if (/^Key[A-Z]$/.test(code)) return { keys: [code.slice(3)], shift: null };
    // the numeric keypad types digits and its signs
    if (/^Numpad[0-9]$/.test(code)) return { keys: [code.slice(6)], shift: false };
    const np = { NumpadDecimal: '.', NumpadAdd: '+', NumpadSubtract: '-', NumpadMultiply: '*', NumpadDivide: '/', NumpadEqual: '=' }[code];
    if (np) return char(np);
    // positional: the digit row types the Acorn digit keys, shifted or not
    if (/^Digit[0-9]$/.test(code) && (this.keyboardMap === 'positional' || !e.shiftKey)) {
      return { keys: [code.slice(5)], shift: null };
    }
    if (e.key && e.key.length === 1) return char(e.key);
    return null;
  }

  // Acorn SHIFT = physical shift, unless the most recent symbolic key needs
  // a particular shift state (e.g. '=' is shifted - on both machines).
  updateShift() {
    let want = null;
    for (const e of this.active) if (e.shift !== null && e.shift !== undefined) want = e.shift;
    let L = this.physShift.L, R = this.physShift.R;
    if (want === true) { if (!L && !R) L = true; }
    else if (want === false) { L = false; R = false; }
    if (L !== this.applied.L) { this.machine.key('LSHIFT', L); this.applied.L = L; }
    if (R !== this.applied.R) { this.machine.key('RSHIFT', R); this.applied.R = R; }
  }

  updateJoyKeys() {
    let bits = 0;
    for (const [, m] of this.pressed) if (m.joy !== undefined) bits |= m.joy;
    for (const d of this.joyDelayed) bits |= d.joy;
    this.joyKeyBits = bits;
    this.pushJoy();
  }

  setJoyKeysEnabled(on) {
    if (on === this.joyKeysEnabled) return;
    this.releaseAll();
    this.joyKeysEnabled = on;
  }

  setTouchJoy(bits) {
    this.joyTouchBits = bits;
    this.pushJoy();
  }

  pushJoy() {
    let bits = this.joyKeyBits | this.joyPadBits | this.joyTouchBits;
    // Opposite directions cancel, as they would on a real stick.
    if ((bits & (JOY.UP | JOY.DOWN)) === (JOY.UP | JOY.DOWN)) bits &= ~(JOY.UP | JOY.DOWN);
    if ((bits & (JOY.LEFT | JOY.RIGHT)) === (JOY.LEFT | JOY.RIGHT)) bits &= ~(JOY.LEFT | JOY.RIGHT);
    this.machine.setJoystick(bits);
  }

  // Poll gamepads (call once per animation frame).
  pollGamepads() {
    if (!this.gamepadEnabled || !navigator.getGamepads) return;
    let bits = 0;
    const keysDown = new Set();
    for (const gp of navigator.getGamepads()) {
      if (!gp || !gp.connected) continue;
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      const b = (i) => gp.buttons[i] && gp.buttons[i].pressed;
      if (ax < -0.4 || b(14)) bits |= JOY.LEFT;
      if (ax > 0.4 || b(15)) bits |= JOY.RIGHT;
      if (ay < -0.4 || b(12)) bits |= JOY.UP;
      if (ay > 0.4 || b(13)) bits |= JOY.DOWN;
      for (const [btn, key] of Object.entries(this.gamepadButtons)) {
        if (b(Number(btn))) keysDown.add(key);
      }
      for (const i of [0, 1, 2, 3, 4, 5, 6, 7]) {
        if (b(i) && !(String(i) in this.gamepadButtons)) bits |= JOY.FIRE;
      }
    }
    if (bits !== this.joyPadBits) { this.joyPadBits = bits; this.pushJoy(); }
    for (const k of keysDown) if (!this.padKeys.has(k)) this.machine.key(k, true);
    for (const k of this.padKeys) if (!keysDown.has(k)) this.machine.key(k, false);
    this.padKeys = keysDown;
  }
}
