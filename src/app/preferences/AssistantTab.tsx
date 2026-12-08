import { useId } from 'react';
import { t } from '../../core/i18n';
import { ASSISTANT_TOOL_KINDS, ASSISTANT_TOOLS, type AssistantToolKind } from '../../core/model/assistantTools';
import { ASSISTANT_SCOPE, scopeWords } from '../../core/model/suggestionScope';
import { assistantContactDetailsChange } from '../../core/ops/assistantEdits';
import { cx } from '../../ui/cx';
import { ask } from '../ask';
import { projectStore, useProject } from '../projectStore';
import { LocalHttpPanel } from './LocalHttpPanel';

// Settings → AI assistant (7.6, Phase 7 decision 14): what the MCP server reads and writes, said plainly. Every tool with
// one line, from the one list the server registers (src/core/model/assistantTools.ts); what the assistant can suggest,
// from the scope row itself (scopeWords), so neither can drift from what the code does; and whether stored contact details
// are read. "Let the assistant read contact details" (Kevin, Dec 6) is the project's own switch, off by default: a
// project edit (`assistant_contact_details`), applied at once and undone with ⌘Z as Settings → Project's fields are,
// never a draft; the server reads it from the file. Turning it on asks first (Kevin, Dec 7), in the app's own window
// with Cancel first and focused, since the choice is saved in the file and holds for anyone who opens it; turning it
// off asks nothing.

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

const KIND_LABEL: Readonly<Record<AssistantToolKind, 'assistant.kind.read' | 'assistant.kind.check' | 'assistant.kind.propose'>> = {
  read: 'assistant.kind.read',
  check: 'assistant.kind.check',
  propose: 'assistant.kind.propose',
};

export function AssistantTab() {
  const name = useProject((s) => s.project?.name ?? null);
  const projectId = useProject((s) => s.project?.projectId ?? null);
  const contacts = useProject((s) => (projectId === null ? false : s.records[projectId]?.props.assistant_contact_details === true));
  const noteId = useId();
  const scope = scopeWords(ASSISTANT_SCOPE);
  return (
    <div className="flex max-w-[620px] flex-col gap-3 p-4" data-assistant-tab="">
      <p className="text-[13px]">{t('assistant.intro')}</p>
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
      {ASSISTANT_TOOL_KINDS.map((kind) => {
        const tools = ASSISTANT_TOOLS.filter((tool) => tool.kind === kind);
        return (
          <section key={kind} aria-label={t(KIND_LABEL[kind])} className="flex flex-col border border-border">
            <h4 className="border-b border-border px-3 py-1.5 text-[13px] font-bold">{t(KIND_LABEL[kind])}</h4>
            <ul className="flex flex-col">
              {tools.map((tool) => (
                <li key={tool.name} className="flex flex-col gap-0.5 border-b border-border px-3 py-2 last:border-b-0" data-assistant-tool={tool.name}>
                  <span className="font-mono text-[12px]">{tool.name}</span>
                  <span className="text-[13px]">{t(tool.words)}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <section aria-label={scope.title} className="flex flex-col gap-1" data-assistant-scope="">
        <h3 className="sb-label">{scope.title}</h3>
        <ul className="flex flex-col gap-1">
          {scope.lines.map((line) => (
            <li key={line} className="text-[13px]">
              {line}
            </li>
          ))}
        </ul>
      </section>
      <LocalHttpPanel />
    </div>
  );
}
