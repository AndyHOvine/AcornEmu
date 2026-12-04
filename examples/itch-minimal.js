// A locked-down page for players: the minimal toolbar (pause, joystick keys,
// save states, CRT, sound, fullscreen), no file loading, no settings.

export default {
  ui: {
    title: 'My BBC Micro Game',
    minimal: true,
    allowFileDrop: false,
    settings: false,
    // buttons for phones and tablets
    touchKeys: ['RETURN', 'SPACE', 'Y', 'N'],
  },
  media: { disc: 'games/game.ssd' },
};
