// Game configuration for this page. Edit this file for each game you publish.
// Every option is optional; see README.md for the full list.
//
// Paths are relative to index.html. Put your game files in the games/ folder.

export default {
  ui: {
    title: 'AcornEmu',
    // Show the "Click to start" screen (needed on itch.io for sound and keyboard focus).
    clickToStart: true,
    // Minimal view: only pause, joystick keys, save states, CRT, sound and fullscreen.
    minimal: false,
  },

  // 'bbc' (BBC Micro Model B) or 'electron' (Acorn Electron)
  model: 'bbc',

  // What to load. Leave empty to start at the machine's prompt.
  media: {
    // disc: 'games/mygame.ssd',     // an .ssd or .dsd disc (or a .zip of one)
    // tape: 'games/mygame.uef',     // a .uef tape
    // program: 'games/mygame.bin', load: '&1900', exec: '&1900',   // a program file
  },

  // true: run the disc or tape as the machine would (SHIFT+BREAK, CHAIN"").
  // false: only put it in. A string is typed once the machine is ready.
  autostart: true,

  // Sideways RAM in slots 4-7.
  swram: true,

  // 'fast' or 'real' (1200 baud). The page runs at full speed while the tape moves.
  tapeSpeed: 'fast',

  joystick: {
    // 'adc' (the BBC's analogue port, the Electron's Plus 1), 'firstbyte' (Electron) or 'none'
    type: 'adc',
    // Start with the cursor keys and Ctrl acting as the joystick (players toggle with F9).
    keyboard: false,
  },

  video: {
    crt: true,           // CRT emulation: beam spread and scan lines
    filter: true,        // CRT filter: bulge, corners, glow, mask (or an object of settings)
    border: 'normal',    // 'normal', 'full', 'tight', 'none' (only the screen)
  },
};
