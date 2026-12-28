// The bundled MCP server starts and lists its tools (Connect Claude Code): the installers' check that the file the app
// ships (mcp/server.mjs among its resources) runs by itself with a plain Node, with nothing beside it. Started with this
// Node from an empty folder of its own, given a project that isn't there (listing the tools reads no project), it is
// spoken to over stdio by hand, as an assistant would: initialize, the initialized notice, tools/list. Its tools must be
// exactly src/core/model/assistantTools.ts's.
//
//   node scripts/mcpServerCheck.ts <server file>
//
// Prints the count and the names; exits 1 with a plain line when it doesn't start, doesn't answer within 30 s, or its
// names differ. Writes nothing; deletes only the folder it made. Plain TypeScript Node runs as is (type stripping).

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error -- Node runs this file as it is and needs the extension (TS5097); the types still come through.
import { ASSISTANT_TOOLS } from '../src/core/model/assistantTools.ts';

const TIME_LIMIT_MS = 30_000;

/** The tools' names the server answered, or a plain line on why there are none. */
async function listTools(server: string, dir: string): Promise<string[]> {
  const child = spawn(process.execPath, [server, join(dir, 'Harbor Lights.sbd')], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    return await new Promise<string[]>((done, fail) => {
      const timer = setTimeout(() => {
        fail(new Error(`The MCP server didn't answer within ${String(TIME_LIMIT_MS / 1000)} s.`));
      }, TIME_LIMIT_MS);
      const finish = (error: Error | null, names: string[] = []) => {
        clearTimeout(timer);
        if (error === null) done(names);
        else fail(error);
      };
      child.on('error', () => {
        finish(new Error('The MCP server didn\'t start.'));
      });
      child.on('exit', (code) => {
        finish(new Error(`The MCP server stopped before it listed its tools (exit code ${String(code)}).`));
      });
      const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
      // Messages over stdio are one JSON object a line.
      let buffered = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffered += chunk;
        for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
          const line = buffered.slice(0, end).trim();
          buffered = buffered.slice(end + 1);
          if (line === '') continue;
          let message: { id?: unknown; result?: { tools?: unknown }; error?: unknown };
          try {
            message = JSON.parse(line) as typeof message;
          } catch {
            finish(new Error('The MCP server wrote something that isn\'t a JSON-RPC message.'));
            return;
          }
          if (message.error !== undefined) {
            finish(new Error(`The MCP server answered request ${String(message.id)} with an error.`));
          } else if (message.id === 1) {
            send({ jsonrpc: '2.0', method: 'notifications/initialized' });
            send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
          } else if (message.id === 2) {
            const tools = message.result?.tools;
            if (!Array.isArray(tools)) finish(new Error('The MCP server\'s tools/list answer has no list of tools.'));
            else finish(null, tools.map((tool: { name?: unknown }) => (typeof tool.name === 'string' ? tool.name : '')));
          }
        }
      });
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'storiiboard-server-check', version: '0.0.0' } },
      });
    });
  } finally {
    child.removeAllListeners('exit');
    // Stopped, and waited for, so the folder it ran in is no longer in use when it is deleted (Windows refuses that).
    if (child.exitCode === null && child.signalCode === null) {
      const gone = once(child, 'exit');
      child.kill();
      await gone;
    }
  }
}

/** Whether two lists of names hold the same names, as many times each. */
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((name, i) => name === y[i]);
}

async function main(): Promise<number> {
  const file = process.argv[2];
  if (file === undefined) {
    console.log('Usage: node scripts/mcpServerCheck.ts <server file>');
    return 1;
  }
  const dir = mkdtempSync(join(tmpdir(), 'sbd-mcp-check-'));
  try {
    const names = await listTools(resolve(file), dir);
    console.log(`The MCP server lists ${String(names.length)} tools: ${names.join(', ')}`);
    const expected = ASSISTANT_TOOLS.map((tool) => tool.name);
    if (!sameNames(names, expected)) {
      console.log(`Its tools aren't the ${String(expected.length)} in src/core/model/assistantTools.ts: ${expected.join(', ')}`);
      return 1;
    }
    return 0;
  } catch (error) {
    console.log(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    // The server is stopped; on Windows its handle on the folder may take a moment to go.
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

process.exitCode = await main();
