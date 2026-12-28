import { t } from '../../core/i18n';
import { ASSISTANT_TOOL_KINDS, ASSISTANT_TOOLS, type AssistantToolKind } from '../../core/model/assistantTools';
import { ASSISTANT_SCOPE, scopeWords } from '../../core/model/suggestionScope';

// What the assistant can read and write (7.6): every tool with its line, from the one list the server registers
// (src/core/model/assistantTools.ts), and what it can suggest, from the scope row itself (scopeWords). Settings → AI
// assistant and the Connect Claude Code window both show it from here, so neither can drift from the other or the code.

const KIND_LABEL: Readonly<Record<AssistantToolKind, 'assistant.kind.read' | 'assistant.kind.check' | 'assistant.kind.propose'>> = {
  read: 'assistant.kind.read',
  check: 'assistant.kind.check',
  propose: 'assistant.kind.propose',
};

/** The tools by kind, then the scope; the caller puts its own heading above them. */
export function AssistantReach() {
  const scope = scopeWords(ASSISTANT_SCOPE);
  return (
    <>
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
    </>
  );
}
