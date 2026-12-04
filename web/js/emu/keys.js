// The keyboards of the BBC Micro and the Electron, by AcornEmu key name.
//
// BBC Micro: a key is its MOS internal key number, row * 16 + column (the
// number the MOS writes to the System VIA's port A to test a key: bits 0-3
// the column 0-9, bits 4-6 the row 0-7; INKEY(-1 - number) reads it). Row 0
// holds SHIFT, CTRL and the eight keyboard links (columns 2-9), which aren't
// keys. Checked against the Advanced User Guide's internal key number table
// and B-em's keyboard matrix (src/keyboard.c).
//
// Electron: a key is column * 4 + row. The ULA reads the keyboard when ROM 8
// or 9 is paged: a read of $8000-$BFFF with address line An low (n 0-13)
// selects column n, and data bits 0-3 are the column's four rows, 1 for each
// key held. The layout is Elkulator's (src/mem.c), which matches the Electron
// Advanced User Guide.

const BBC = {
  SHIFT: 0x00, CTRL: 0x01,
  Q: 0x10, 3: 0x11, 4: 0x12, 5: 0x13, F4: 0x14, 8: 0x15, F7: 0x16, '-': 0x17, '^': 0x18, LEFT: 0x19,
  F0: 0x20, W: 0x21, E: 0x22, T: 0x23, 7: 0x24, I: 0x25, 9: 0x26, 0: 0x27, '_': 0x28, DOWN: 0x29,
  1: 0x30, 2: 0x31, D: 0x32, R: 0x33, 6: 0x34, U: 0x35, O: 0x36, P: 0x37, '[': 0x38, UP: 0x39,
  CAPSLOCK: 0x40, A: 0x41, X: 0x42, F: 0x43, Y: 0x44, J: 0x45, K: 0x46, '@': 0x47, ':': 0x48, RETURN: 0x49,
  SHIFTLOCK: 0x50, S: 0x51, C: 0x52, G: 0x53, H: 0x54, N: 0x55, L: 0x56, ';': 0x57, ']': 0x58, DELETE: 0x59,
  TAB: 0x60, Z: 0x61, SPACE: 0x62, V: 0x63, B: 0x64, M: 0x65, ',': 0x66, '.': 0x67, '/': 0x68, COPY: 0x69,
  ESCAPE: 0x70, F1: 0x71, F2: 0x72, F3: 0x73, F5: 0x74, F6: 0x75, F8: 0x76, F9: 0x77, '\\': 0x78, RIGHT: 0x79,
};

// [column, rows 0-3]
const ELK_COLUMNS = [
  ['RIGHT', 'COPY', null, 'SPACE'],
  ['LEFT', 'DOWN', 'RETURN', 'DELETE'],
  ['-', 'UP', ':', null],
  ['0', 'P', ';', '/'],
  ['9', 'O', 'L', '.'],
  ['8', 'I', 'K', ','],
  ['7', 'U', 'J', 'M'],
  ['6', 'Y', 'H', 'N'],
  ['5', 'T', 'G', 'B'],
  ['4', 'R', 'F', 'V'],
  ['3', 'E', 'D', 'C'],
  ['2', 'W', 'S', 'X'],
  ['1', 'Q', 'A', 'Z'],
  ['ESCAPE', 'CAPSLOCK', 'CTRL', 'SHIFT'],
];

const ELK = {};
ELK_COLUMNS.forEach((rows, col) => rows.forEach((name, row) => { if (name) ELK[name] = col * 4 + row; }));

// Other names for the same keys.
const ALIASES = { ESC: 'ESCAPE', ENTER: 'RETURN', DEL: 'DELETE', BACKSPACE: 'DELETE', CAPS: 'CAPSLOCK', FUNC: 'CAPSLOCK', CONTROL: 'CTRL',
  CURSOR_UP: 'UP', CURSOR_DOWN: 'DOWN', CURSOR_LEFT: 'LEFT', CURSOR_RIGHT: 'RIGHT', LSHIFT: 'SHIFT', RSHIFT: 'SHIFT' };
for (const t of [BBC, ELK]) for (const [a, k] of Object.entries(ALIASES)) if (t[k] !== undefined && t[a] === undefined) t[a] = t[k];

export const BBC_KEYS = BBC;
export const ELECTRON_KEYS = ELK;

export function keyTable(model) {
  return model === 'electron' ? ELECTRON_KEYS : BBC_KEYS;
}

// Characters that can be typed, as [key, shifted], for each keyboard (the
// UK BBC keyboard and the Electron's). Used by typeText and the page's
// symbolic keyboard mapping.
function charMap(model) {
  const m = {};
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { m[c] = [c, false]; m[c.toLowerCase()] = [c, false]; }
  for (const c of '0123456789') m[c] = [c, false];
  m[' '] = ['SPACE', false];
  m['\r'] = ['RETURN', false];
  m['\n'] = ['RETURN', false];
  if (model === 'electron') {
    for (const c of '-:;/.,') m[c] = [c, false];
    Object.assign(m, {
      '!': ['1', true], '"': ['2', true], '#': ['3', true], '$': ['4', true], '%': ['5', true],
      '&': ['6', true], "'": ['7', true], '(': ['8', true], ')': ['9', true], '@': ['0', true],
      '=': ['-', true], '*': [':', true], '+': [';', true], '?': ['/', true], '>': ['.', true], '<': [',', true],
    });
  } else {
    for (const c of '-^@[]:;,./\\_') m[c] = [c, false];
    Object.assign(m, {
      '!': ['1', true], '"': ['2', true], '#': ['3', true], '$': ['4', true], '%': ['5', true],
      '&': ['6', true], "'": ['7', true], '(': ['8', true], ')': ['9', true],
      '=': ['-', true], '~': ['^', true], '{': ['[', true], '}': [']', true], '*': [':', true], '+': [';', true],
      '<': [',', true], '>': ['.', true], '?': ['/', true], '|': ['\\', true], '£': ['_', true],
    });
  }
  return m;
}

export const BBC_CHARS = charMap('bbc');
export const ELECTRON_CHARS = charMap('electron');
