// A BBC Micro or Electron disc (.ssd / .dsd) or tape (.uef): Hewco BASIC's
// release step and most games.
//
// 1. Put your disc or tape in web/games/ and change 'game.ssd' below to its name.
// 2. Copy this file over web/config.js (see examples/README.md).

export default {
  ui: { title: 'My BBC Micro Game' },

  // 'bbc' (BBC Micro Model B) or 'electron' (Acorn Electron)
  model: 'bbc',

  // Run as the machine would: a disc with SHIFT+BREAK (its !BOOT), a tape
  // with CHAIN"". Without the Acorn ROMs AcornEmu's own MOS runs the !BOOT's
  // CHAIN "LOADER" and the LOADER's *RUN lines itself.
  media: { disc: 'games/game.ssd' },

  // The cursor keys stay cursor keys; press F9 to make them the joystick.
  joystick: { keyboard: false },
};
