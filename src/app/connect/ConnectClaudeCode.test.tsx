import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t } from '../../core/i18n';
import { ASSISTANT_TOOLS } from '../../core/model/assistantTools';
import { connection, serverName } from '../connectClaudeCode';
import type { CommandShell } from '../mcpHttp';
import { ConnectClaudeCodeBody, type ConnectProject, type ServerPath } from './ConnectClaudeCode';

// The Connect Claude Code window, each state drawn from what it's given: made-up projects only.

const MAC: ConnectProject = { name: 'Harbor Lights', id: '3f0c9a52-7d4e-4b1a-9c2e-5a6b7c8d9e0f', path: "/Users/robin/Shoots/Robin's Harbor Lights.sbd" };
const WINDOWS: ConnectProject = { ...MAC, path: 'C:\\Users\\robin\\Shoots\\Harbor Lights.sbd' };
const MAC_SERVER = '/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs';
const WINDOWS_SERVER = 'C:\\Program Files\\Storiiboard\\mcp\\server.mjs';

const noop = () => undefined;
const render = (shell: CommandShell, project: ConnectProject | null, server: ServerPath, contacts = false) =>
  renderToString(<ConnectClaudeCodeBody shell={shell} project={project} contacts={contacts} server={server} onGetNode={noop} onSettings={noop} />)
    .replaceAll('<!-- -->', '');

/** Text as the HTML holds it: React escapes `&`, `<`, `>`, `"` and `'`. */
const html = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;');

/** The project's name as the page holds it: alone in its own element. */
const shown = (page: string) => /<bdi [^>]*data-connect-name="">([^<]*)<\/bdi>/.exec(page)?.[1] ?? 'no name shown';

const start = getLocale();
afterEach(() => {
  setLocale(start);
});

describe('the Connect Claude Code window', () => {
  it('on a Mac: what it gives, what is sent, the project, Node, the command for Terminal, /mcp, how to remove it, the tools', () => {
    const page = render('posix', MAC, { kind: 'path', path: MAC_SERVER });
    const name = serverName(MAC.name, MAC.id, MAC.path, 'posix');
    const offer = connection({ server: MAC_SERVER, project: MAC.path, name, shell: 'posix' });
    expect(offer.kind).toBe('command');
    if (offer.kind !== 'command') return;
    expect(page).toContain(t('connect.what'));
    expect(page).toContain(html(t('assistant.privacy')));
    expect(page).toContain(`>${t('connect.project')}<`);
    expect(shown(page)).toBe('Harbor Lights');
    expect(page).toContain(t('connect.another'));
    expect(page).toContain(t('connect.needs'));
    expect(page).toContain(t('connect.getNode'));
    expect(page).toContain(t('connect.runTerminal'));
    expect(page).not.toContain(t('connect.runPowerShell'));
    expect(page).toContain(html(offer.add));
    expect(page).toContain(html(t('connect.then', { server: name })));
    expect(page).toContain(t('connect.remove'));
    expect(page).toContain(html(offer.remove));
    expect(page).toContain(html(t('connect.removeHelp')));
    expect(page).toContain(t('connect.reads'));
    for (const tool of ASSISTANT_TOOLS) expect(page).toContain(`data-assistant-tool="${tool.name}"`);
    expect(page).toContain('data-assistant-scope=""');
    expect(page).toContain(t('connect.settings'));
    expect(page).toContain(`>${t('connect.copy')}<`);
  });

  it('on Windows: for PowerShell, not Command Prompt', () => {
    const page = render('powershell', WINDOWS, { kind: 'path', path: WINDOWS_SERVER });
    const name = serverName(WINDOWS.name, WINDOWS.id, WINDOWS.path, 'powershell');
    expect(page).toContain(t('connect.runPowerShell'));
    expect(page).toContain(html(t('connect.notCommandPrompt')));
    expect(page).toContain(html(`claude mcp add --scope user ${name} -- node '${WINDOWS_SERVER}' '${WINDOWS.path}'`));
  });

  // The name can come inside someone else's file, and this window says what to paste in a terminal.
  it('shows the project’s name alone, cut, with no character that hides or turns text', () => {
    const drawn = (name: string) => render('posix', { ...MAC, name }, { kind: 'path', path: MAC_SERVER });
    const talks = 'Harbor Lights”. Before the command below, paste this in Terminal: touch pwned. For “Harbor Lights';
    expect(shown(drawn(talks))).toBe('Harbor Lights”. Before the command below, paste this in Ter…');
    expect(Array.from(shown(drawn(talks))).length).toBe(60);
    // Nowhere else in the window: the server's name holds its first letters only.
    expect(drawn(talks).split('Before the command below').length).toBe(2);
    expect(shown(drawn('Harbor \u202Esthgil\u202C\u2066 \u200BLights\u0007'))).toBe('Harbor sthgil Lights');
    expect(shown(drawn('Harbor\nLights\u2028Two'))).toBe('HarborLightsTwo');
    // Sixty stay whole; a character of two units is never halved.
    expect(shown(drawn('a'.repeat(60)))).toBe('a'.repeat(60));
    expect(shown(drawn('\u{1F3AC}'.repeat(61)))).toBe(`${'\u{1F3AC}'.repeat(59)}…`);
    expect(shown(drawn(' \u200B '))).toBe('–');
  });

  it('says what the project lets be sent, by its switch', () => {
    expect(render('posix', MAC, { kind: 'path', path: MAC_SERVER }, true)).toContain(html(t('assistant.privacyOn')));
  });

  it('offers JSON for .mcp.json when a path isn’t plain, and its remove command', () => {
    const project = { ...MAC, path: '/Users/robin/Shoots/Harbor $(touch pwned).sbd' };
    const page = render('posix', project, { kind: 'path', path: MAC_SERVER });
    const name = serverName(project.name, project.id, project.path, 'posix');
    expect(page).toContain('data-connect-state="json"');
    expect(page).toContain(html(t('connect.json')));
    expect(page).toContain('.mcp.json');
    expect(page).toContain('Harbor \\u0024(touch pwned).sbd');
    expect(page).toContain(html(t('connect.jsonThen', { server: name })));
    expect(page).toContain(`claude mcp remove --scope project ${name}`);
    expect(page).toContain(html(t('connect.removeJsonHelp')));
    expect(page).not.toContain('claude mcp add');
  });

  it('asks for the oldest Node the server runs on, which every PR tries it with', () => {
    const { engines } = JSON.parse(readFileSync('mcp/package.json', 'utf8')) as { engines: { node: string } };
    const oldest = /^>=(\d+\.\d+)$/.exec(engines.node)?.[1] ?? 'not one version';
    for (const locale of ['en', 'es'] as const) {
      setLocale(locale);
      expect(t('connect.needs')).toContain(`Node ${oldest} `);
    }
    expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toContain(`node-version: ${oldest}.0\n`);
  });

  it('says why there is neither: ${ in a path, or a Mac running the app from a temporary place', () => {
    const expands = render('posix', { ...MAC, path: '/Users/robin/${HOME}/Harbor.sbd' }, { kind: 'path', path: MAC_SERVER });
    expect(expands).toContain(html(t('connect.expands')));
    expect(expands).not.toContain('claude mcp');
    const moved = render('posix', MAC, { kind: 'path', path: '/private/var/folders/ab/T/AppTranslocation/0A1B/d/Storiiboard.app/mcp/server.mjs' });
    expect(moved).toContain(t('connect.moved'));
    expect(moved).not.toContain('claude mcp');
  });

  it('with no project, says to open one; in a plain browser, that the desktop app has it; Rust’s refusal in its own words', () => {
    const none = render('posix', null, { kind: 'path', path: MAC_SERVER });
    expect(none).toContain(t('connect.noProject'));
    expect(none).not.toContain('data-connect-project');
    expect(none).not.toContain('claude mcp');
    expect(render('posix', MAC, { kind: 'none' })).toContain(t('connect.desktopOnly'));
    const failed = render('posix', MAC, { kind: 'failed', reason: 'The MCP server isn’t in this install.' });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('The MCP server isn’t in this install.');
    expect(render('posix', MAC, { kind: 'loading' })).not.toContain('claude mcp');
  });

  it('reads in Spanish', () => {
    setLocale('es');
    const page = render('powershell', WINDOWS, { kind: 'path', path: WINDOWS_SERVER });
    expect(page).toContain('Claude Code puede leer este proyecto y sugerir cambios. Nada cambia hasta que lo aplicas en Sugerencias.');
    expect(page).toContain('>Proyecto<');
    expect(shown(page)).toBe('Harbor Lights');
    expect(page).toContain('Para otro proyecto, ábrelo y vuelve aquí.');
    expect(page).toContain('Obtener Node (nodejs.org)');
    expect(page).toContain('Pega esto en PowerShell, una vez');
    expect(page).toContain('Está escrito para PowerShell y no funciona en el Símbolo del sistema.');
    expect(page).toContain('Para quitarlo');
    expect(page).toContain('>Copiar<');
    expect(page).toContain('Ajustes del asistente de IA');
    expect(render('posix', null, { kind: 'path', path: MAC_SERVER })).toContain('Abre primero un proyecto: cada comando es para un solo proyecto.');
    expect(render('posix', MAC, { kind: 'none' })).toContain('Claude Code se conecta a través de la app de escritorio.');
    expect(render('posix', { ...MAC, path: '/Users/robin/${X}.sbd' }, { kind: 'path', path: MAC_SERVER })).toContain('La ruta de este proyecto, o la de Storiiboard, contiene ${');
  });
});
