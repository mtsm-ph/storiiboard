import { useEffect, useId, useState } from 'react';
import { localizeError, t } from '../../core/i18n';
import { Button } from '../../ui/Button';
import { TextField, Toggle } from '../../ui/fields';
import {
  commandShellFor,
  mcpHttp,
  portAllowed,
  PortInUse,
  portInUseKey,
  randomPort,
  startCommand,
  switchOff,
  switchOnFree,
  type McpHttpState,
  type McpHttpStore,
} from '../mcpHttp';
import { useProject } from '../projectStore';

// Settings → AI assistant → Local HTTP (7.10, Phase 7 decision 15): this computer's switch for the MCP server's local
// HTTP. On makes a new token, writes only its hash (mcpHttp.ts) and shows the token here once, with Copy, the URL and the
// command that starts the server; leaving Settings forgets it. Off clears the file, so the token stops working. New token
// is off then on, at a new port. The port is picked at random whenever the switch is off (round 2: never a fixed
// default), and the person may type another before switching on. The app never starts the server.

type Copy = 'ready' | 'copied' | 'failed';

const reasonOf = (error: unknown) => localizeError(typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

const userAgent = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

export function LocalHttpPanel({ store = mcpHttp }: { store?: McpHttpStore | null }) {
  const aboutId = useId();
  const projectPath = useProject((s) => s.project?.file.path ?? null);
  const [state, setState] = useState<McpHttpState | null>(null);
  const [port, setPort] = useState(() => String(randomPort()));
  // The port this panel last picked at random: while the field still holds it, it may be drawn again if it's in use.
  const [picked, setPicked] = useState(port);
  // The token just made, held only while this panel is open: never stored, never shown again.
  const [token, setToken] = useState<string | null>(null);
  const [copy, setCopy] = useState<Copy>('ready');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!store) return;
    let live = true;
    store.read().then(
      (read) => {
        if (!live) return;
        setState(read);
        if (read.port !== null) setPort(String(read.port));
      },
      (error: unknown) => {
        if (live) setProblem(t('assistant.http.failed', { reason: reasonOf(error) }));
      },
    );
    return () => {
      live = false;
    };
  }, [store]);

  if (!store) {
    return (
      <section className="flex flex-col gap-2 border-t border-border pt-3" data-local-http="">
        <h3 className="sb-label">{t('assistant.http.switch')}</h3>
        <p className="text-[13px]">{t('assistant.http.unavailable')}</p>
      </section>
    );
  }

  const pickPort = () => {
    const fresh = String(randomPort());
    setPort(fresh);
    setPicked(fresh);
  };

  const run = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    work().then(
      () => {
        setBusy(false);
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(t('assistant.http.failed', { reason: reasonOf(error) }));
      },
    );
  };

  // `retry`: the port is one picked at random, so another is drawn when it's in use (round 3); a typed one is kept.
  const turnOn = async (typed: string, retry: boolean) => {
    const wanted = Number(typed.trim());
    if (typed.trim() === '' || !portAllowed(wanted)) {
      setProblem(t('assistant.http.portWrong'));
      return;
    }
    let made: Awaited<ReturnType<typeof switchOnFree>>;
    try {
      made = await switchOnFree(store, wanted, retry);
    } catch (error) {
      if (!(error instanceof PortInUse)) throw error;
      setProblem(t(portInUseKey(error), { port: String(error.port) }));
      return;
    }
    setState(made.state);
    if (made.state.port !== null) setPort(String(made.state.port));
    setToken(made.token);
    setCopy('ready');
  };

  const turnOff = async () => {
    setState(await switchOff(store));
    setToken(null);
    setCopy('ready');
    // Off, a fresh port is ready for the next switch on.
    pickPort();
  };

  const on = state?.on === true;
  const shownPort = state?.port ?? Number(port);
  const url = `http://127.0.0.1:${String(shownPort)}/mcp`;
  const shell = commandShellFor(userAgent());
  const start = startCommand(projectPath, t('assistant.http.projectPlaceholder'), shell);

  return (
    <section aria-label={t('assistant.http.switch')} className="flex flex-col gap-2 border-t border-border pt-3" data-local-http="">
      <Toggle
        label={t('assistant.http.switch')}
        checked={on}
        disabled={state === null || busy}
        describedBy={aboutId}
        onChange={(checked) => {
          run(
            checked
              ? async () => {
                  await turnOn(port, port === picked);
                }
              : turnOff,
          );
        }}
      />
      <p id={aboutId} className="text-[13px]">
        {t('assistant.http.about')}
      </p>
      <TextField
        label={t('assistant.http.port')}
        mono
        inputMode="numeric"
        value={port}
        disabled={on || busy}
        aria-describedby={`${aboutId}-port`}
        onChange={(event) => {
          setPort(event.currentTarget.value);
          setProblem(null);
        }}
      />
      <p id={`${aboutId}-port`} className="text-[12px] text-text-muted">
        {t('assistant.http.portHelp')}
      </p>
      {problem !== null && (
        <p role="alert" className="text-[13px] font-semibold" data-local-http-problem="">
          {problem}
        </p>
      )}
      {on && (
        <div className="flex flex-col gap-2" data-local-http-on="">
          {token !== null ? (
            <div className="flex flex-col gap-1">
              <span className="sb-label">{t('assistant.http.token')}</span>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 border border-text px-2 py-1 font-mono text-[12px] break-all select-all" data-local-http-token="">
                  {token}
                </code>
                <Button
                  onClick={() => {
                    const clipboard = (navigator as Partial<Navigator>).clipboard;
                    if (!clipboard) {
                      setCopy('failed');
                      return;
                    }
                    clipboard.writeText(token).then(
                      () => {
                        setCopy('copied');
                      },
                      () => {
                        setCopy('failed');
                      },
                    );
                  }}
                >
                  {copy === 'copied' ? t('assistant.http.copied') : t('assistant.http.copy')}
                </Button>
              </div>
              <p className="text-[13px] font-semibold">{copy === 'failed' ? t('assistant.http.notCopied') : t('assistant.http.tokenOnce')}</p>
              <p className="text-[12px] text-text-muted" data-local-http-clipboard="">
                {t('assistant.http.clearClipboard')}
              </p>
            </div>
          ) : (
            <p className="text-[13px]">{t('assistant.http.tokenHidden')}</p>
          )}
          <div className="flex flex-col gap-1">
            <span className="sb-label">{t('assistant.http.url')}</span>
            <code className="font-mono text-[12px] select-all" data-local-http-url="">
              {url}
            </code>
            <p className="text-[12px] text-text-muted" data-local-http-off-when-stopped="">
              {t('assistant.http.offWhenStopped')}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <span className="sb-label">{shell === 'powershell' ? t('assistant.http.commandPowerShell') : t('assistant.http.command')}</span>
            <code className="font-mono text-[12px] break-all select-all" data-local-http-command="">
              {start.command}
            </code>
            {start.unsafe && (
              <p className="text-[12px] font-semibold" data-local-http-path-unsafe="">
                {t('assistant.http.pathUnsafe')}
              </p>
            )}
            <p className="text-[12px] text-text-muted">{t('assistant.http.commandHelp')}</p>
          </div>
          <Button
            className="self-start"
            disabled={busy}
            onClick={() => {
              run(async () => {
                await turnOff();
                // A new token comes with a new port: whatever took the old one can't keep waiting for it.
                await turnOn(String(randomPort()), true);
              });
            }}
          >
            {t('assistant.http.newToken')}
          </Button>
        </div>
      )}
    </section>
  );
}
