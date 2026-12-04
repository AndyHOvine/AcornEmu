// Runs every headless test in sequence.
// Set KLAUS_TEST_BIN to the 6502 functional test binary to include the CPU test.
// The tests that need the Acorn ROMs (web/roms, see README, "ROMs") are skipped without them.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tests = ['cpu.mjs', 'video.mjs', 'timing.mjs', 'input.mjs', 'sound.mjs', 'programs.mjs', 'state.mjs', 'package.mjs', 'browser.mjs'];
let failed = 0;
for (const t of tests) {
  const file = fileURLToPath(new URL(t, import.meta.url));
  console.log(`\n=== ${t}`);
  const r = spawnSync(process.execPath, [file], { stdio: 'inherit' });
  if (r.status !== 0) failed++;
}
console.log(failed ? `\n${failed} test file(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
