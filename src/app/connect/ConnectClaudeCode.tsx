import { useEffect, useId, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { localizeError, t } from '../../core/i18n';
import { cleanText } from '../../core/model/suggestion';
import { Button } from '../../ui/Button';
import { InAppWindow } from '../../ui/InAppWindow';
import { connection, serverName } from '../connectClaudeCode';
import { commandShellFor, type CommandShell } from '../mcpHttp';
import { mcpServerPath } from '../mcpServer';
import { showNotice } from '../notice';
import { openLink } from '../opener';
import { AssistantReach } from '../preferences/AssistantReach';
import { useProject } from '../projectStore';
import { openSettings } from '../settings/settingsStore';
import { isMac } from '../shell/undoShortcuts';
import { closeConnectClaudeCode, connectStore } from './connectStore';

// Connect Claude Code (Kevin, Dec 8 and Dec 12): a window with the one command that connects Claude Code to the open
// project, ready to paste, or the same server as JSON for `.mcp.json` when a path can't go into a command, or why there
// is neither (src/app/connectClaudeCode.ts decides which). The app runs nothing: it shows text and copies it. Opened from
// the sidebar's foot and from Settings → AI assistant.

/** Where Node comes from: opened in the browser, never fetched by the app. */
export const NODE_DOWNLOAD = 'https://nodejs.org/en/download';

/** Where the server is, as far as the window knows: this build has none, still asking Rust, the path, or Rust's refusal. */
export type ServerPath = { kind: 'none' } | { kind: 'loading' } | { kind: 'path'; path: string } | { kind: 'failed'; reason: string };

export interface ConnectProject {
  /** The name the sidebar shows. */
  name: string;
  id: string;
  path: string;
}

/** The file Claude Code reads a project's servers from: its own name, never translated. */
const MCP_JSON = '.mcp.json';

/** Longest a project's name shows here, in characters: enough to know it by. */
const LONGEST_SHOWN = 60;

/**
 * The project's name as this window shows it. The name can come inside someone else's file, and this is the window that
 * says what to paste in a terminal: so it stands on a line of its own, never in a sentence it could close and go on
 * from, with no control, invisible or direction character, and cut.
 */
function shownName(name: string): string {
  const characters = Array.from(cleanText(name, LONGEST_SHOWN + 1));
  if (characters.length === 0) return '–';
  return characters.length > LONGEST_SHOWN ? `${characters.slice(0, LONGEST_SHOWN - 1).join('').trimEnd()}…` : characters.join('');
}

type CopyState = 'ready' | 'copied' | 'failed';

/**
 * Text to paste, whole (wrapped, never cut) and selectable, with Copy. Copy's three states as Local HTTP's token has
 * them, said to a screen reader through a status line; they belong to the text copied, so a new text starts at ready.
 * When the clipboard refuses, the text is selected and takes the focus, so the keyboard can copy it too.
 */
function CopyText({ label, text, kind }: { label: string; text: string; kind: 'command' | 'json' | 'remove' }) {
  const labelId = useId();
  const [copy, setCopy] = useState<{ state: CopyState; text: string }>({ state: 'ready', text });
  const state = copy.text === text ? copy.state : 'ready';
  const shown = useRef<HTMLPreElement>(null);
  const refused = () => {
    setCopy({ state: 'failed', text });
    if (!shown.current) return;
    shown.current.focus();
    window.getSelection()?.selectAllChildren(shown.current);
  };
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="sb-label">
        {label}
      </span>
      <div className="flex items-start gap-2">
        <pre
          ref={shown}
          role="group"
          aria-labelledby={labelId}
          tabIndex={-1}
          className="min-w-0 flex-1 border border-text px-2 py-1 font-mono text-[12px] break-all whitespace-pre-wrap select-all"
          data-connect-text={kind}
        >
          {text}
        </pre>
        <Button
          aria-describedby={labelId}
          data-connect-copy={kind}
          onClick={() => {
            const clipboard = (navigator as Partial<Navigator>).clipboard;
            if (!clipboard) {
              refused();
              return;
            }
            clipboard.writeText(text).then(() => {
              setCopy({ state: 'copied', text });
            }, refused);
          }}
        >
          {state === 'copied' ? t('connect.copied') : t('connect.copy')}
        </Button>
      </div>
      <p role="status" className="text-[13px] font-semibold" data-connect-copied={kind}>
        {state === 'failed' ? t('connect.notCopied', { keys: isMac() ? '⌘C' : 'Ctrl+C' }) : state === 'copied' ? <span className="sr-only">{t('connect.copied')}</span> : null}
      </p>
    </div>
  );
}

/** What the window says between its intro and the assistant's reach: the command, the JSON, or why there's neither. */
function Offer({ shell, project, server }: { shell: CommandShell; project: ConnectProject | null; server: ServerPath }) {
  if (server.kind === 'none') return <p className="text-[13px] font-semibold" data-connect-state="desktop-only">{t('connect.desktopOnly')}</p>;
  if (project === null) return <p className="text-[13px] font-semibold" data-connect-state="no-project">{t('connect.noProject')}</p>;
  if (server.kind === 'loading') return null;
  if (server.kind === 'failed') return <p role="alert" className="text-[13px] font-semibold" data-connect-state="failed">{server.reason}</p>;
  const name = serverName(project.name, project.id, project.path, shell);
  const offer = connection({ server: server.path, project: project.path, name, shell });
  if (offer.kind === 'none') {
    return (
      <p className="text-[13px] font-semibold" data-connect-state={offer.why}>
        {offer.why === 'expands' ? t('connect.expands') : t('connect.moved')}
      </p>
    );
  }
  return (
    <>
      {offer.kind === 'command' ? (
        <section className="flex flex-col gap-2" data-connect-state="command" data-connect-server={name}>
          <CopyText label={shell === 'powershell' ? t('connect.runPowerShell') : t('connect.runTerminal')} text={offer.add} kind="command" />
          {shell === 'powershell' && <p className="text-[12px] text-text-muted">{t('connect.notCommandPrompt')}</p>}
          <p className="text-[13px]">{t('connect.then', { server: name })}</p>
        </section>
      ) : (
        <section className="flex flex-col gap-2" data-connect-state="json" data-connect-server={name}>
          <p className="text-[13px]">{t('connect.json')}</p>
          <CopyText label={MCP_JSON} text={offer.json} kind="json" />
          <p className="text-[13px]">{t('connect.jsonThen', { server: name })}</p>
        </section>
      )}
      <section className="flex flex-col gap-2 border-t border-border pt-3" data-connect-remove="">
        <CopyText label={t('connect.remove')} text={offer.remove} kind="remove" />
        <p className="text-[12px] text-text-muted">{offer.kind === 'command' ? t('connect.removeHelp') : t('connect.removeJsonHelp')}</p>
      </section>
    </>
  );
}

interface ConnectBodyProps {
  shell: CommandShell;
  project: ConnectProject | null;
  /** Whether the project lets the assistant read its stored contact details: Settings' own line on what is sent. */
  contacts: boolean;
  server: ServerPath;
  onGetNode: () => void;
  onSettings: () => void;
}

/** The window's content, from what it's given: so each state can be drawn and tested without a project or Rust. */
export function ConnectClaudeCodeBody({ shell, project, contacts, server, onGetNode, onSettings }: ConnectBodyProps) {
  const readsId = useId();
  return (
    <div className="flex flex-col gap-3 p-4" data-connect-body="">
      <p className="text-[13px]">{t('connect.what')}</p>
      <p className="text-[13px]" data-connect-privacy="">
        {contacts ? t('assistant.privacyOn') : t('assistant.privacy')}
      </p>
      {project !== null && (
        <div className="flex flex-col gap-1" data-connect-project="">
          <span className="sb-label">{t('connect.project')}</span>
          <bdi className="text-[13px] font-semibold wrap-anywhere" data-connect-name="">
            {shownName(project.name)}
          </bdi>
          <p className="text-[12px] text-text-muted">{t('connect.another')}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-[13px]">{t('connect.needs')}</p>
        <Button onClick={onGetNode} data-connect-node="">
          {t('connect.getNode')}
        </Button>
      </div>
      <Offer shell={shell} project={project} server={server} />
      <section aria-labelledby={readsId} className="flex flex-col gap-3 border-t border-border pt-3">
        <h3 id={readsId} className="sb-label">
          {t('connect.reads')}
        </h3>
        <AssistantReach />
      </section>
      <Button className="self-start" onClick={onSettings} data-connect-settings="">
        {t('connect.settings')}
      </Button>
    </div>
  );
}

const reasonOf = (error: unknown) => localizeError(typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

const userAgent = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

export function ConnectClaudeCodeHost() {
  const open = useStore(connectStore, (s) => s.open);
  if (!open) return null;
  return <ConnectClaudeCodeWindow />;
}

function ConnectClaudeCodeWindow() {
  const id = useProject((s) => s.project?.projectId ?? null);
  const path = useProject((s) => s.project?.file.path ?? null);
  // The name the sidebar shows: the project's title, else its file's.
  const name = useProject((s) => {
    const title = s.project ? s.records[s.project.projectId]?.props.title : undefined;
    return typeof title === 'string' && title !== '' ? title : (s.project?.name ?? null);
  });
  const contacts = useProject((s) => (id === null ? false : s.records[id]?.props.assistant_contact_details === true));
  const [server, setServer] = useState<ServerPath>(mcpServerPath === null ? { kind: 'none' } : { kind: 'loading' });

  useEffect(() => {
    if (mcpServerPath === null) return;
    let live = true;
    mcpServerPath().then(
      (found) => {
        if (live) setServer({ kind: 'path', path: found });
      },
      (error: unknown) => {
        if (live) setServer({ kind: 'failed', reason: reasonOf(error) });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const project = id !== null && path !== null && name !== null ? { name, id, path } : null;
  return (
    <InAppWindow title={t('connect.title')} onClose={closeConnectClaudeCode} width={640}>
      <ConnectClaudeCodeBody
        shell={commandShellFor(userAgent())}
        project={project}
        contacts={contacts}
        server={server}
        onGetNode={() => {
          void openLink(NODE_DOWNLOAD).catch(showNotice);
        }}
        onSettings={() => {
          closeConnectClaudeCode();
          openSettings('assistant');
        }}
      />
    </InAppWindow>
  );
}
