import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';
// @ts-expect-error -- Vite's config loader asks for the extension (TS5097); the types still come through.
import { licences } from './licences.ts';

// The MCP server's build (7.5): src/core imports without file extensions, as the app's bundler reads it, so the server
// is bundled with the Vite the repo already has (its Rolldown) into one ES module for Node, dist/server.js (git-ignored),
// with nothing new to install. `npm run build --prefix mcp` builds; `npm start --prefix mcp -- <project.sbd>` starts it.
// Connect Claude Code: the app ships this file (src-tauri/tauri.conf.json's resources, as mcp/server.mjs) and the
// person's own Node runs it from the app's folder, where no mcp/node_modules is. So everything goes in, the SDK and
// zod too (they were read from mcp/node_modules at run time before), and only Node's own modules stay outside; still
// one file, not minified, no source map. The licences of what went in are written beside it, server-LICENSES.txt
// (licences.ts), and ship with it.

export default defineConfig({
  root: import.meta.dirname,
  publicDir: false,
  logLevel: 'warn',
  plugins: [licences()],
  build: {
    ssr: 'src/main.ts',
    outDir: 'dist',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rolldownOptions: {
      external: [...builtinModules, /^node:/],
      output: { format: 'es', entryFileNames: 'server.js', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
