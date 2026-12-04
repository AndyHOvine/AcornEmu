// A machine code program file loaded straight into memory and started at its
// run address (no disc or tape). It runs with or without the Acorn ROMs.

export default {
  ui: { title: 'My Program' },
  model: 'bbc',
  media: { program: 'games/program.bin', load: '&1900', exec: '&1900' },
};
