# AcornEmu

A BBC Micro Model B and Acorn Electron emulator in plain JavaScript for the web browser and
Node, made for publishing BBC Micro and Electron programs on itch.io and for running Hewco
BASIC's BBC and Electron programs. The published game has no dependencies and needs no
server code: it is a folder of static files.

- The **BBC Micro Model B** (32K, the 6845 CRTC and Video ULA, MODEs 0-7 with teletext, two
  6522 VIAs, the SN76489 sound chip, the 8271 disc controller, the cassette) and the **Acorn
  Electron** (32K, its ULA with MODEs 0-6, its sound and cassette), PAL at 50 Hz
- With the Acorn ROMs (not included, see *ROMs*) the machines start as the real ones do:
  the MOS, BBC BASIC and, on the BBC, DFS 1.20. Without them AcornEmu runs its own small MOS,
  which is enough for programs, discs and tapes made by Hewco BASIC
- Cycle-exact 6502 (C64Emu's, which passes Klaus Dormann's functional test) on the bus
  timing of each machine: the BBC's 1MHz cycle stretching, the Electron's 1MHz RAM and the
  ULA taking the RAM in MODEs 0-3
- `.ssd` and `.dsd` discs, `.uef` tapes (gzipped too), program files (`.bin`), and ZIP files
  holding one; discs and tapes start as the machine would start them (SHIFT+BREAK, `CHAIN""`)
- Sideways RAM in slots 4-7; the BBC's analogue joystick, the Electron's Plus 1 joystick or
  the First Byte interface
- CRT emulation and the CRT filter (bulge, rounded corners, scan lines, glow, mask)
- Keyboard joystick (switch with F9), gamepads, touch controls on phones
- Save states: four save and load slots per game, kept in the player's browser

---

## 1. Set up

1. Install **Node.js 18 or newer** from https://nodejs.org/ (the LTS version is fine).
2. Open a terminal in the project folder (the one with `run.bat` in it).
3. Only if you want minified release builds (see *Building*), run once:
   ```
   npm install
   ```
4. Linux and macOS only, once: make the scripts runnable.
   ```
   chmod +x run.sh build.sh
   ```
5. If you have them, put the Acorn ROMs in `web/roms/` (see below).

### ROMs

The Acorn ROMs are **not included**: they are copyrighted and not covered by AcornEmu's
licence. AcornEmu runs without them on its own small MOS (see *Without the ROMs*), but to
start in BASIC, use the DFS or run discs and tapes made for the real machines you need these
files in `web/roms/`, renamed as shown. Each is 16 KB.

| File | ROM | Used for |
| --- | --- | --- |
| `bbc-os12.rom` | BBC Micro MOS 1.20 | the BBC Micro's operating system, at $C000 |
| `basic2.rom` | BBC BASIC 2 | BASIC on both machines (BBC slot 15; Electron slots 10 and 11) |
| `dfs12.rom` | Acorn DFS 1.20 | the BBC Micro's discs (slot 14) |
| `electron-os.rom` | Acorn Electron MOS | the Electron's operating system, at $C000 |

SHA-1 checksums of the expected files:

```
0d9bcaf6a393c9ce2359ed700ddb53c232c2c45d  bbc-os12.rom
4a7393f3a45ea309f744441c16723e2ef447a281  basic2.rom
7e3c536baeae84d6498a14e8405319e01ee78232  dfs12.rom
2863b45dc880a7ed91ad9828795a3eb5ed0bcdd4  electron-os.rom
```

The Electron's BASIC is the BBC's BASIC 2, the same file. Where to find them: the BBC ROMs
are in jsbeeb's `public/roms` folder (`os.rom`, `BASIC.ROM` and `b/DFS-1.2.rom`, at
https://github.com/mattgodbolt/jsbeeb), and in B-em's `roms` folder; the Electron MOS is
`roms/os` in Elkulator's download (http://elkulator.acornelectron.co.uk/). mdfs.net keeps
an archive of Acorn ROMs too. Each ROM is looked for on its own: a missing one is left out
(no DFS: the BBC starts without it; no MOS: the stub MOS runs).

Tests can use one more file, `web/roms/electron-intro.uef`: Elkulator's `tapes/Intro.uef`
(SHA-1 `3e6773570d60b9e465ea1bcb66b995e00ebcf116`), the Electron's introduction tape. It
is never put in a package.

### Without the ROMs

AcornEmu's own MOS (`web/js/emu/stubmos.js`, made by `tools/make-stubmos.mjs`) sets the
machine up as the MOS leaves it in MODE 4 (the screen at $5800, interrupts on, the MOS's
vectors at $0200), passes interrupts and BRKs through IRQ1V and BRKV, and has the MOS's
entry points ($FFB9-$FFF7). Two of them do something: **OSFILE** (A = &FF) loads a file from
the disc or tape put in, and **OSCLI** runs `RUN name`, `/name` or `*name`. Every other call
returns at once. A disc starts from its `!BOOT`: `CHAIN "LOADER"` runs the LOADER's star
commands in order (a BASIC program of `*RUN` lines), and `*RUN` lines run as they are. A
tape starts from its first file. There is no BASIC.

---

## 2. Running

| | Windows | Linux / macOS |
| --- | --- | --- |
| Start | `run.bat` | `./run.sh` |
| Load a disc or tape | `run.bat C:\games\mygame.ssd` | `./run.sh ~/games/mygame.ssd` |
| Load with settings | `run.bat mygame.uef model=electron crt=0` | `./run.sh mygame.uef model=electron crt=0` |

The file can be anywhere on your disk: SSD, DSD, UEF, BIN or a ZIP holding one. The browser
opens on its own; press **Ctrl+C** in the terminal to stop.

Settings you can add after the file:

| Setting | Example | Meaning |
| --- | --- | --- |
| `model` | `model=electron` | `bbc` or `electron` |
| `roms` | `roms=0` | `0` runs the stub MOS even when the ROMs are there |
| `joystick` | `joystick=firstbyte` | `adc`, `firstbyte` (Electron) or `none` |
| `joykeys` | `joykeys=1` | cursor keys as joystick on (`1`) or off (`0`) at start |
| `tapespeed` | `tapespeed=real` | `fast` or `real` |
| `load`, `exec` | `load=%261900` | a program file's load and run addresses (`&` is `%26` in a page address) |
| `crt` / `filter` | `crt=0 filter=0` | CRT emulation / CRT filter on or off |
| `border` | `border=none` | `normal`, `full`, `tight` or `none` |
| `autostart` | `autostart=0` | `1`, `0`, or text to type once the machine is ready |
| `title` | `title="My Game"` | name on the start screen |
| `minimal` | `minimal=1` | minimal toolbar |
| `touchkeys` | `touchkeys=RETURN,SPACE,Y,N` | keys shown as buttons on phones and tablets, or `none` |
| `touchstick` | `touchstick=left,right` | directions the touch stick gives, or `none` |
| `touchfire` | `touchfire=fire,RETURN:GO` | the touch fire buttons, each with an optional label, or `none` |
| `touchslide` | `touchslide=1` | a finger sliding onto the touch stick or a fire button takes it |

You can also drag a file onto the emulator, or use the folder button in the toolbar. Hold
**Shift** while clicking the folder button (or while dropping a file) to put a disc or tape
in without running it: the machine starts at its prompt, and you can type `*CAT`, `CHAIN""`
or press SHIFT+F12 (SHIFT+BREAK) yourself.

The page runs at full speed while the tape motor is on, so tapes load in a moment.

**Save and load.** The floppy disk button in the toolbar opens four save slots. The game
pauses while they are open. **Shift+F9** saves and **Shift+F10** loads the last slot used.
Saves are kept in the browser (IndexedDB), separately for each game and machine.

To run the tests: `npm test`.

---

## 3. Building

`build.bat` (or `./build.sh`) makes a package for itch.io in `dist/`: a folder and a ZIP of it
with `index.html` at its root.

| Command | Result |
| --- | --- |
| `build.bat` | `dist/acornemu/` and `dist/acornemu-itch.zip`: `web/` as `web/config.js` sets it up |
| `build.bat --name mygame` | `dist/mygame/` and `dist/mygame-itch.zip` |
| `build.bat C:\games\mygame.ssd title="My Game" model=electron` | the disc bundled as `games/mygame.ssd`, with the settings over `web/config.js` |
| `build.bat ... --release` | the same, with the code minified (needs `npm install` once) |
| `build.bat ... --no-roms` | the same without the Acorn ROMs (the package runs the stub MOS) |

The settings are those of *Running* (but `roms`). With a file given, the package is named
after it unless `--name` is given, and the file replaces the config's `media`.

---

## 4. Setting up a game

Put the disc or tape in `web/games/`, then set it in `web/config.js`:

```js
export default {
  ui: { title: 'My Game' },
  model: 'bbc',
  media: { disc: 'games/mygame.ssd' },
};
```

A disc starts as SHIFT+BREAK starts it (the DFS runs its `!BOOT`); a tape with `CHAIN""`
(after `*TAPE` when the BBC has a DFS). The Electron has no DFS: with the ROMs its disc's
files become a tape, in the order they are on the disc (`!BOOT` left out), and it types
`CHAIN "LOADER"` (the name the `!BOOT` chains, or the first file). Without the ROMs the stub
MOS runs them (see *Without the ROMs*). A program file (`media.program`) is put in memory
at `media.load` and started at `media.exec` (both `&1900` unless given) once the machine is
ready.

`examples/` has ready-made configs (see `examples/README.md`), among them `game.js`, the
one Hewco BASIC's release step uses.

---

## 5. Publishing on itch.io

1. Build the package: `build.bat --name mygame --release`.
2. On itch.io, make a new project, set **Kind of project** to **HTML**, upload
   `dist/mygame-itch.zip` and tick **This file will be played in the browser**.
3. Set the embed size (960 x 720 suits both machines) and turn on the fullscreen button.

The package contains the ROMs in your `web/roms/` unless built with `--no-roms`: see
*Licences and ROMs*.

---

## Reference

### All config options

| Option | Values | Default |
| --- | --- | --- |
| `model` | `'bbc'`, `'electron'` | `'bbc'` |
| `roms` | `false` runs the stub MOS even when the ROMs are there | `true` |
| `media.disc` | URL of an `.ssd` or `.dsd` (or a `.zip` holding one) | |
| `media.tape` | URL of a `.uef` | |
| `media.file` | URL of any of them; the type is worked out from the name and the bytes | |
| `media.program`, `media.load`, `media.exec` | URL of a program file, its load and run addresses (`'&1900'`, `'$1900'`, `'0x1900'` or a number) | load `&1900`, exec = load |
| `autostart` | `true` (run the disc or tape as the machine would), `false` (only put it in), or text typed once the machine is ready | `true` |
| `type` | extra text typed once the machine is ready | `''` |
| `swram` | sideways RAM in slots 4-7 | `true` |
| `tapeSpeed` | `'fast'` (a byte every 2 ms, short tones) or `'real'` (1200 baud) | `'fast'` |
| `warp.tape` | full speed while the tape motor is on | `true` |
| `joystick.type` | `'adc'` (the BBC's analogue port, the Electron's Plus 1), `'firstbyte'` (Electron), `'none'` | `'adc'` |
| `joystick.keyboard` | start with the cursor keys and Ctrl as the joystick | `false` |
| `joystick.keys` | `{ up, down, left, right, fire }`: one key code or a list per direction | cursor keys; fire = Left Ctrl, Right Ctrl, Right Alt |
| `joystick.buttons` | gamepad button to key name, e.g. `{ 9: 'RETURN' }` | `{}` |
| `keyboardMap` | `'symbolic'` or `'positional'` (the digit row types digits with Shift too) | `'symbolic'` |
| `video.crt` | `true`, `false`, or CRT emulation settings | `true` |
| `video.filter` | `true`, `false`, or CRT filter settings | `true` |
| `video.border` | `'normal'`, `'full'`, `'tight'`, `'none'` (the screen alone, as the program sets it) | `'normal'` |
| `video.aspect` | `'tv'` (a 4:3 TV's shape) or `'square'` (square 16 MHz pixels) | `'tv'` |
| `video.integerScale` | `true`, `false` | `false` |
| `audio.volume` | 0 to 1 | `0.7` |
| `ui.title` | name on the start screen and toolbar | `'AcornEmu'` |
| `ui.minimal` | minimal toolbar: pause, joystick keys, save states, CRT, sound, fullscreen only | `false` |
| `ui.saveStates` | the save and load slots and their hotkeys | `true` |
| `ui.toolbar`, `ui.settings` | show the toolbar / the settings panel | `true` |
| `ui.clickToStart` | show the start screen (needed for sound) | `true` |
| `ui.touchControls` | `'auto'`, `true`, `false` | `'auto'` |
| `ui.touchKeys` | keys shown as touch buttons: key names, `{ key, label }` or `{ keys: [...], label }` | RETURN SPACE ESCAPE Y N |
| `ui.touchStick` | directions the touch stick gives; `[]` for no stick | `['up', 'down', 'left', 'right']` |
| `ui.touchFire` | touch fire buttons: `'fire'`, a direction or a key name, as `'name:label'`, `{ joy, label }`, `{ key, label }` or `{ keys: [...], label }` | `['fire']` |
| `ui.touchSlide` | a finger sliding onto the touch stick or a fire button takes it | `false` |
| `ui.allowFileDrop` | let players load their own files | `true` |
| `hotkeys` | `{ joystickToggle: 'F9', warp: 'F10', fullscreen: 'F11', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' }` | |
| `persist` | remember each player's choices in their browser | `true` |
| `persistShared` | share those choices with every page that uses AcornEmu on the same site | `true` |
| `urlParams` | allow `?disc=` style overrides in the page address | `true` |
| `romPath` | folder of the ROM files | `'roms/'` |

**CRT emulation settings** (`video.crt`) and defaults: `blur` 100, `scanlineShade` 800,
`contrast` and `brightness` 1000, `gamma` 2200, `saturation` 1000, `tint` 1000,
`oddLinesPhase` and `oddLinesOffset` 1125 (PAL's colour error on alternate lines).

**CRT filter settings** (`video.filter`): as C64Emu's (`scale`, `everyNLines`,
`linesDarkened`, `darkness`, `direction`, `bulge`, `corners`, `cornerDot`, `bleed`, `glow`,
`mask`, `maskShape`, `maskWidth`, `tintColor`, `tint`, `roll`, `rollingBar`).

**Page address overrides**:
`index.html?disc=games/x.ssd&model=electron&roms=0&crt=0&joykeys=1` (also `file`, `tape`,
`program` with `load` and `exec`, `joystick`, `tapespeed`, `filter`, `border`, `title`,
`minimal`, `touchkeys`, `touchstick`, `touchfire`, `touchslide`, `autostart`).

### Controls

| PC | BBC Micro / Electron |
| --- | --- |
| Letters, digits, punctuation | typed as you see them (symbolic), SHIFT pressed or let go as the Acorn keyboard needs |
| Numeric keypad | digits and `. + - * / =` |
| Esc | ESCAPE |
| Backspace, Delete | DELETE |
| End | COPY |
| Tab | TAB (BBC) |
| Ctrl | CTRL (when the keyboard joystick is off) |
| Caps Lock | CAPS LOCK (on the Electron also FUNC) |
| Cursor keys | cursor keys (when the keyboard joystick is off) |
| F1 to F8, Insert | f1 to f8, f0 (BBC) |
| F12 | BREAK (with Shift: SHIFT+BREAK) |
| Cursor keys + Ctrl | joystick (when on) |
| F9 | keyboard joystick on or off |
| F10 / F11 | warp / fullscreen |
| Shift+F9 / Shift+F10 | save / load the last save slot used |

Paste text (Ctrl+V) to type it in. The settings panel has BREAK too.

**The joystick.** On the BBC Micro it is the analogue port: channels 0 (left-right) and 1
(up-down) of the uPD7002 ADC read 65520 at the left or top, 0 at the right or bottom and 32768
in the middle (BASIC's `ADVAL(1)` and `ADVAL(2)`), and fire is the System VIA's port B bit 4
(low when pressed; `ADVAL(0) AND 3`). On the Electron, `adc` is the Plus 1's ADC at &FC70
(8 bits: 255 at the left or top, 1 at the right or bottom, 128 in the middle; fire on &FC72
bit 4, low when pressed), and `firstbyte` is the First Byte interface at &FCC0 (bits 0-4 up,
down, left, right and fire, low when pressed). Opposite directions
cancel.

### Key names

`m.key(name, down)`, `ui.touchKeys` and the gamepad buttons take these names. A name the
machine's keyboard doesn't have does nothing.

| | Both machines | BBC Micro only |
| --- | --- | --- |
| Letters and digits | `A`-`Z`, `0`-`9` | |
| Keys | `RETURN` `SPACE` `DELETE` `COPY` `ESCAPE` `SHIFT` `CTRL` `CAPSLOCK` `UP` `DOWN` `LEFT` `RIGHT` `BREAK` | `TAB` `SHIFTLOCK` `F0`-`F9` (the red keys f0-f9) |
| Symbols | `-` `:` `;` `,` `.` `/` | `^` `_` `@` `[` `]` `\` |

Other names: `ESC` = `ESCAPE`, `ENTER` = `RETURN`, `DEL` and `BACKSPACE` = `DELETE`,
`CAPS` and `FUNC` = `CAPSLOCK` (FUNC is the Electron's CAPS LOCK key), `CONTROL` = `CTRL`,
`CURSOR_UP` and so on = `UP` and so on, `LSHIFT` and `RSHIFT` = `SHIFT`. `BREAK` resets
the machine (memory kept) when it goes down.

On the BBC Micro each key is its MOS internal key number, row x 16 + column (the number
`INKEY(-1 - n)` tests); on the Electron, column x 4 + row as the ULA reads it. Both tables
were checked against the real MOS's `INKEY` (`tools/test/input.mjs`).

### Using AcornEmu from your own page

```js
import { AcornEmu } from './js/acornemu.js';
const emu = await AcornEmu.create(document.getElementById('acornemu'), options);
emu.addFile('game.ssd', bytes);   // then emu.reset() (or before init, in loadConfiguredMedia)
emu.reset();              // restart the disc or tape
emu.breakKey();           // press BREAK
emu.resetToBasic();       // power on without running it, keeping it in
emu.unload();             // take it out and power on
emu.setModel('electron');
emu.setJoystickType('firstbyte');
emu.setJoystickKeys(true);
emu.setVideo({ border: 'none', crt: false });
emu.typeText('*CAT\r');
await emu.saveState(1);   // slots 1 to 4
await emu.loadState(1);
emu.machine;              // the emulated machine (below)
```

`init()` loads the ROMs that are there, calls `loadConfiguredMedia()` (which loads `media`
from the config; a page can replace it to supply its own file through `addFile`), builds the
machine and plans the autostart (`planAutostart()`). `emu.renderer.draw(fb, 800, 288,
display)` draws a frame; `emu.audio` is the sound output (`push(Float32Array)` of mono
samples, `sampleRate`).

### The machine without a page (Node)

`web/js/emu/acorn.js` needs no browser, so tools, tests and debuggers can run the machines:

```js
const { Acorn, JOY, FB_W, FB_H, PALETTE, CLOCK, MODELS } = await import('./web/js/emu/acorn.js');
const m = new Acorn({ model: 'bbc', roms: { os, basic, dfs } });   // roms optional: {} runs the stub MOS
m.autoRun(ssdBytes, 'game.ssd');  // start a disc or tape as the machine would
m.runFrame();                     // one frame (39936 cycles at 2 MHz, 50.08 a second)
m.key('A', true);                 // a key (see Key names)
m.setJoystick(JOY.UP | JOY.FIRE); // bits: 1 up, 2 down, 4 left, 8 right, 16 fire
m.mem[0x1900];                    // memory as the CPU sees it (the paged slot at $8000)
m.peek(0xFE4D);                   // memory as the CPU sees it now, I/O included, without side effects
m.poke(0x70, 1);                  // a write as the CPU would make it (RAM, sideways RAM, I/O)
m.saveState();                    // and m.loadState(state) on a machine of the same model and ROMs
```

Constructor options: `model` (`'bbc'` or `'electron'`), `roms` (`{ os, basic, dfs }` as
16K `Uint8Array`s, each optional; without `os` the stub MOS runs; the Electron ignores
`dfs`), `joystick` (`'adc'`, `'firstbyte'` or `'none'`), `swram` (the sideways RAM slots,
default `[4, 5, 6, 7]`), `sampleRate` (48000), `tapeSpeed` (`'fast'` or `'real'`), `links`
(the BBC's keyboard links, default 0: MODE 7 at power on).

Running:
- `runFrame()` runs until the next vertical sync (the frame buffer then holds the whole
  field); `runCycles(n)` runs n 2MHz cycles. `frameDone` set to true ends the frame being
  run. `cycles` counts 2MHz cycles, `frames` frames, `clock` is 2000000 and
  `cyclesPerFrame` the length of the last frame (39936 with the MOS's modes).
- `busy` is true while the tape moves (the page runs at full speed then).
- `hardReset()` is a power on, `reset()` BREAK (memory kept).

Programs and media:
- `autoRun(bytes, name)` puts a disc (`.ssd`, `.dsd`) or tape (`.uef`) in, powers on and
  starts it as *Setting up a game* says (with the ROMs: SHIFT held through the power on for
  a disc, `CHAIN""` typed for a tape; without: the stub MOS's `!BOOT` / LOADER handling).
- `injectProgram(bytes, load, exec)` puts a program in memory and starts it, as `*RUN`
  would, once the machine is ready (it runs the machine until then): without the ROMs from
  the stub's idle loop (a program that returns goes back to it); with the ROMs from BASIC's
  prompt (one that returns goes back to BASIC; if BASIC is already waiting, RETURN is typed
  to bring a fresh prompt). Called in an `onReady` handler, the program starts as the
  handler returns.
- `insertDisc(bytes, sides)`, `ejectDisc()`, `insertTape(bytes)` (rewound), `ejectTape()`;
  `disc` is the disc put in (`catalogue()`, `readFile(name)`); `findFile(name)` gives a
  file from the disc or tape as `{ name, load, exec, data }`.
- `loadSwramBank(slot, bytes)` fills a sideways RAM slot (it becomes RAM if it wasn't);
  `swramSlots` lists the RAM slots in ascending order; `slotBytes(n)` gives a slot's 16K;
  `pageIn(n)` pages a slot in at $8000.
- `messages` collects the stub MOS's complaints (a file not found and so on).

Keyboard:
- `key(name, down)`, `releaseAllKeys()`, `hasKey(name)`.
- `typeText(text)` types through the keyboard, each key held 3 frames then 2 frames free
  (letters unshifted: capitals, as the machines start with CAPS LOCK on; `\r` or `\n` is
  RETURN); `typingDone`; `cancelTyping()`; `holdKey(name, frames)`.
- `onReady(fn)` calls `fn(machine)` once, the next time the machine is ready: BASIC waiting
  for a line at its prompt (with the ROMs: OSWORD 0 called with A = 0 at $FFF1), or the stub
  MOS in its idle loop.

Picture:
- `fb` is the frame buffer: 800 x 288 bytes (`FB_W` x `FB_H`), one byte a 16 MHz pixel
  (each 62.5 ns of 50 us of each line, 288 lines of the field), each a physical colour 0-7
  (bit 0 red, bit 1 green, bit 2 blue; `PALETTE` has them as RGB). The MOS's MODE 0-6
  screens (640 x 256) start at x 80, y 17 (y 19 for the BBC's MODEs 3 and 6, whose 25 rows
  are 10 lines); MODE 7's 40 x 25 characters take 640 x 250 at x 48, y 9 (a character is
  16 frame buffer pixels wide, 1 us at the 1 MHz character clock, and 10 lines high).
- `display` is the rectangle the screen took up in the last frame (`{ x, y, w, h }`).
- `pixel(x, y)` is a frame buffer pixel's colour.

Screenshots:
- `screenshot()` gives `{ width: 800, height: 288, data }`, the frame buffer as RGBA bytes
  (`Uint8ClampedArray`). On a 4:3 TV a frame buffer pixel is 0.4615 of a line's height
  (`PIXEL_ASPECT` in `renderer.js`), so scale x by about 0.46 (or y by about 2.17) for a
  picture of the TV's shape.

Sound: `m.sound.take()` gives the mono `Float32Array` samples made since the last take, at
`sampleRate` (`setSampleRate(rate)`).

Debuggers: `m.cpu.trapFlags[pc]` and `m.cpu.onTrap(pc)` (true skips the instruction) stop at
addresses, as in C64Emu and PetEmu. The machine uses them itself (the stub MOS's entry
points, BASIC's OSWORD 0 at $FFF1), so a debugger keeps the flags it finds set and calls the
handler it replaces for addresses it doesn't own. The registers are `m.cpu.pc`, `a`, `x`,
`y`, `s` and the flags `n`, `v`, `d`, `i`, `z`, `c`. `m.video` is the BBC's CRTC and Video ULA
or the Electron's ULA (also `m.ula`); `m.sysvia`, `m.uservia`, `m.acia`, `m.fdc` the BBC's
chips; `m.tape` the cassette.

### Timing

The CPU runs at 2 MHz. Both machines make 312 lines of 64 us a frame with the MOS's modes:
39936 cycles, 50.08 frames a second.

BBC Micro: RAM, the ROMs and the fast I/O take one 2MHz cycle; the 1MHz parts (FRED and
JIM at $FC00-$FDFF; in SHEILA the CRTC, ACIA and serial ULA at $FE00-$FE1F, the VIAs at
$FE40-$FE7F, the ADC at $FEC0-$FEDF) stretch the access to end on the 1MHz clock, 2 or 3
cycles. The CRTC runs at 2 MHz in MODEs 0-3 and 1 MHz in MODEs 4-7, as the Video ULA's
control bit 4 says. The vertical sync interrupt (System VIA CA1) comes on line 272 in MODEs
0-6 (R7 = 34 rows of 8 lines). A User VIA timer 1 started in one-shot mode with N interrupts
N + 1.5 us later.

Electron: the ROMs run at 2 MHz; RAM, I/O and the keyboard at 1 MHz (2 or 3 cycles); in
MODEs 0-3 the ULA has the RAM for 40 us of each picture line, and a RAM access waits for it.
So a loop in RAM runs at half the BBC's speed in MODEs 4-6 and at 0.49 of that again in
MODEs 0-3, and at the BBC's speed in ROM (all measured by `tools/test/timing.mjs`). The
display end interrupt comes on the picture's last line (255, or 249 in MODEs 3 and 6) at
cycle 96 of it, the real time clock interrupt at the start of line 99.

The timing comes from the BBC Micro Service Manual, the Advanced User Guides, the 6522 data
sheet, and B-em's, Elkulator's, ElectronFpga's (David Banks's and Dominic Plunkett's ULA)
and MAME's sources, as each file says.

### What is left out or approximate

- Interlace: the even and odd fields are drawn the same (MODE 7 with the CRTC's interlace
  sync and video draws each field's lines in the 288 lines).
- MODE 7's characters come from the MOS ROM's font (the SAA5050's own, with its character
  rounding, isn't drawn); without the ROMs MODE 7 draws no text. Colours, mosaics (joined
  and separated), hold, double height, flash, conceal and the background are drawn.
- The CRTC's display and cursor skew (R8 bits 4-7) are ignored.
- The Electron's Plus 1 is its joystick only: no printer, no cartridges.
- Tapes: no saving; the fast speed sends a byte every 2 ms (4000 cycles) and cuts tones to
  12 byte times and gaps to 2, which the MOS's tape reading accepts.
- The Electron has no disc drive: with the ROMs its discs run as a tape of the disc's files.
- `injectProgram` with the ROMs types RETURN when BASIC is already waiting for a line.
- Not there: the speech chip, Econet, the Tube, the BBC's RS423 and printer port, and
  writing a disc back to a file (writes stay in the machine's copy).

### Testing

`npm test` runs the tests in `tools/test`:

- `video.mjs`: every MOS MODE 0-6's pixels on both machines, the BBC's screen wrap and a
  palette change in the middle of a frame, and MODE 7's teletext codes (3,304,640 pixel
  checks).
- `timing.mjs`: the interrupts and speeds in *Timing*.
- `input.mjs`: every key name on both machines against the real MOS's `INKEY` (72 on the
  BBC, 54 on the Electron), typing, the joysticks.
- `sound.mjs`: tones at the expected pitches.
- `programs.mjs`: discs and tapes laid out as Hewco BASIC lays them out, with and without
  the ROMs on both machines, sideways RAM loading, the MOS and BASIC starting, the
  Electron's introduction tape.
- `state.mjs`: save states on both machines, with and without the ROMs, and that
  `stubmos.js` is up to date.
- `package.mjs`: the package made as Hewco BASIC's release step makes it, opened in a
  browser.
- `browser.mjs`: the page in a headless Chrome or Edge, when one is found.

The tests that need the ROMs are skipped without them. The test programs are assembled by
`tools/test/asm.mjs`, a small 6502 assembler. Set `KLAUS_TEST_BIN` to Klaus Dormann's
`6502_functional_test.bin` to run it on the 6502 core too.

---

## Licences and ROMs

- AcornEmu is under the GNU General Public License, version 2 or (at your option) any later
  version. See `LICENSE`, which lists where each part comes from; files with code from VICE
  say so at their top.
- The 6502 core, the VIA, save states, sound output, input, the user interface, the page,
  the renderer, the CRT filter and the tools come from PetEmu and C64Emu (and before them
  Viccy H20), by HEWCO.
- The scan line stage of the renderer is derived from VICE (`src/video/render2x2pal.c`, John
  Selck), Copyright (C) The VICE Team (GPL v2 or later).
- Packages made by `build` include `LICENSE`, and release builds keep the VICE notice at
  the top of `renderer.js`.
- The Acorn ROMs are not part of AcornEmu, are not covered by its licence and are not
  included (see *ROMs*). A package made by `build` contains the ROMs in your `web/roms/`
  unless built with `--no-roms`, so make sure you are comfortable with that before
  publishing.
