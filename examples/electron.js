// An Acorn Electron tape (.uef). The page runs at full speed while the tape
// moves, so it loads in a moment.

export default {
  ui: { title: 'My Electron Game' },
  model: 'electron',
  media: { tape: 'games/game.uef' },
  // 'adc' (the Plus 1's analogue port), 'firstbyte' (the First Byte interface) or 'none'
  joystick: { type: 'firstbyte', keyboard: true },
};
