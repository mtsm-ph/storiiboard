// Runs Vitest with the drive letter upper-case on Windows (Dec 8): `npm test`, `npm run test:unit -- <paths>`, and the
// MCP server's tests (`node ../scripts/vitest.mjs`).
//
// Why: started from a folder spelled `c:\...`, npx and npm hand Vitest an entry path with a lower-case drive, and its
// worker then loads the runner twice: once as file:///c:/.../vitest/dist/chunks/run.*.js (the worker's own path) and
// once as file:///C:/... (the test file's `import 'vitest'`, through Vite's resolver). Node keys modules by URL, so
// they are two copies; the runner is set in one and read from the other, and every file fails to load with "Vitest
// failed to find the runner" or "Cannot read properties of undefined (reading 'config')". A trace of one failing run
// showed both URLs in the same worker; the same run from `C:\...` passes. Elsewhere this runs the same entry as is.

import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * A Windows path with its drive letter upper-case (`c:\a` → `C:\a`, `c:/a` → `C:/a`); any other path as it is.
 * @param {string} path
 * @returns {string}
 */
export function upperDrive(path) {
  return path.replace(/^([a-z]):(?=[\\/]|$)/, (_, drive) => `${drive.toUpperCase()}:`);
}

/** Whether this file is the one Node was started with (compared without the drive's case), not an import. */
function isMain() {
  const started = process.argv[1];
  if (!started) return false;
  const self = fileURLToPath(import.meta.url);
  return process.platform === 'win32'
    ? resolve(started).toLowerCase() === self.toLowerCase()
    : resolve(started) === self;
}

function run() {
  const repo = upperDrive(dirname(dirname(fileURLToPath(import.meta.url))));
  if (process.platform === 'win32') process.chdir(upperDrive(process.cwd()));
  const entry = join(repo, 'node_modules', 'vitest', 'vitest.mjs');
  const child = spawn(process.execPath, [entry, ...process.argv.slice(2)], { stdio: 'inherit' });
  // Ctrl+C reaches Vitest itself through the shared console; a signal sent to this process alone is passed on.
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('exit', (code, signal) => {
    if (!signal) process.exit(code ?? 1);
    // Ends the same way Vitest did, so a caller sees the signal and not a code.
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  });
}

if (isMain()) run();
