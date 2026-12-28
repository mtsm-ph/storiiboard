import { useEffect, useId, useState } from 'react';
import { t } from '../../core/i18n';
import { assistantContactDetailsChange } from '../../core/ops/assistantEdits';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { ask } from '../ask';
import { openConnectClaudeCode } from '../connect/connectStore';
import { mcpHttp } from '../mcpHttp';
import { projectStore, useProject } from '../projectStore';
import { AssistantReach } from './AssistantReach';
import { LocalHttpPanel } from './LocalHttpPanel';

// Settings → AI assistant (7.6, Phase 7 decision 14): what the MCP server reads and writes, said plainly. Every tool with
// one line, from the one list the server registers (src/core/model/assistantTools.ts); what the assistant can suggest,
// from the scope row itself (scopeWords), so neither can drift from what the code does; and whether stored contact details
// are read. "Let the assistant read contact details" (Kevin, Dec 6) is the project's own switch, off by default: a
// project edit (`assistant_contact_details`), applied at once and undone with ⌘Z as Settings → Project's fields are,
// never a draft; the server reads it from the file. Turning it on asks first (Kevin, Dec 7), in the app's own window
// with Cancel first and focused, since the choice is saved in the file and holds for anyone who opens it; turning it
// off asks nothing.
//
// Connect Claude Code… (Kevin, Dec 12) opens the window with the command, right after the intro. Local HTTP goes under
// Advanced, closed at first; open at first when Local HTTP is on, so a switch that is on is never out of sight. The
// panel stays drawn while closed (hidden), so a token just shown isn't lost by folding it away.

/** True only when the person picks the action; Escape, the close button, Cancel or a second question answer no. */
async function askContacts(): Promise<boolean> {
  const answer = await ask({
    title: t('assistant.contactsConfirm.title'),
    text: t('assistant.contactsConfirm.text'),
    choices: [
      { id: 'cancel', label: t('common.cancel') },
      { id: 'on', label: t('assistant.contactsConfirm.action'), variant: 'primary' },
    ],
    cancel: 'cancel',
  });
  return answer === 'on';
}

/** Advanced, open or closed: closed at first, and opened once when this computer's Local HTTP is read as on. */
function useAdvancedOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!mcpHttp) return;
    let live = true;
    mcpHttp.read().then(
      (state) => {
        if (live && state.on) setOpen(true);
      },
      () => {
        // The panel reads it too and says why it couldn't.
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return [open, setOpen];
}

export function AssistantTab() {
  const name = useProject((s) => s.project?.name ?? null);
  const projectId = useProject((s) => s.project?.projectId ?? null);
  const contacts = useProject((s) => (projectId === null ? false : s.records[projectId]?.props.assistant_contact_details === true));
  const noteId = useId();
  const advancedId = useId();
  const [advanced, setAdvanced] = useAdvancedOpen();
  return (
    <div className="flex max-w-[620px] flex-col gap-3 p-4" data-assistant-tab="">
      <p className="text-[13px]">{t('assistant.intro')}</p>
      <Button className="self-start" data-assistant-connect="" onClick={openConnectClaudeCode}>
        {t('assistant.connect')}
      </Button>
      <p className="text-[13px]" data-assistant-privacy="">
        {contacts ? t('assistant.privacyOn') : t('assistant.privacy')}
      </p>
      {projectId !== null && (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            role="switch"
            aria-checked={contacts}
            aria-describedby={noteId}
            data-assistant-contacts=""
            onClick={() => {
              if (contacts) {
                void projectStore.getState().applyWith((now) => ({ changes: assistantContactDetailsChange(now, projectId, false) }));
                return;
              }
              void askContacts().then((yes) => {
                // The edit reads the records as they are when the answer comes, so a second press, or a project
                // switched meanwhile, never applies twice or lands in another project.
                if (yes) void projectStore.getState().applyWith((now) => ({ changes: assistantContactDetailsChange(now, projectId, true) }));
              });
            }}
            className={cx(
              'self-start border-[1.5px] border-text px-2 py-0.5 text-[12px] font-semibold',
              // On the ink fill, the focus ring is paper and inside (DESIGN.md: never ink on ink).
              contacts ? 'bg-text text-text-inverse focus-visible:-outline-offset-4 focus-visible:outline-text-inverse' : 'hover:bg-surface-raised',
            )}
          >
            {t('assistant.contactDetails')}
          </button>
          <p id={noteId} className="text-[12px] text-text-muted">
            {t('assistant.contactDetailsNote')}
          </p>
        </div>
      )}
      <p className="text-[13px]">{name === null ? t('assistant.arriveNoProject') : t('assistant.arrive', { folder: `${name} Suggestions` })}</p>
      <h3 className="sb-label">{t('assistant.tools')}</h3>
      <AssistantReach />
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <button
          type="button"
          aria-expanded={advanced}
          aria-controls={advancedId}
          data-assistant-advanced=""
          onClick={() => {
            setAdvanced(!advanced);
          }}
          className="flex items-center gap-2 self-start border-[1.5px] border-text px-2 py-0.5 text-[12px] font-semibold hover:bg-surface-raised"
        >
          <span aria-hidden="true" className="font-mono">
            {advanced ? '−' : '+'}
          </span>
          {t('assistant.advanced')}
        </button>
        <div id={advancedId} hidden={!advanced}>
          <LocalHttpPanel />
        </div>
      </div>
    </div>
  );
}
