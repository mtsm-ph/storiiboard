import { useId, useRef, useState } from 'react';
import { BREAKDOWN_LABEL, BREAKDOWN_LISTS, cleanLine, MAX_LINE, type BreakdownList, type StoredLines } from '../../core/model/breakdown';
import type { BreakdownEdit } from '../../core/ops/breakdownEdits';
import { t } from '../../core/i18n';
import { Button, IconButton } from '../../ui/Button';
import { CloseGlyph } from '../../ui/glyphs';
import { listNote, outcomeWords, putsBack, type BreakdownOutcome } from './breakdownOutcome';

export type { BreakdownOutcome } from './breakdownOutcome';

// A scene's breakdown in its details (7.7, Phase 7 decision 9): five lists of plain lines (props, wardrobe, vehicles,
// stunts, VFX). A line is added with Enter (or Add), changed in place (saved when left or on Enter, Escape puts it back),
// and removed with its own button; each is one edit, so one ⌘Z. This part only draws: the edit is worked out from the
// records when it lands (breakdownEdits.ts), and says when a line was there already or the list is full. A write that
// was refused puts back what was there: the typed line in the new-line field, the stored line in a changed one
// (breakdownOutcome.ts).

const INPUT = 'h-8 w-full min-w-0 border border-text bg-surface-raised px-2.5 text-[13px] text-text placeholder:text-text/70';

export interface BreakdownSectionProps {
  lists: Readonly<Record<BreakdownList, StoredLines>>;
  /** One edit of one list; settles with how it went. */
  onEdit: (list: BreakdownList, edit: BreakdownEdit) => Promise<BreakdownOutcome>;
}

export function BreakdownSection({ lists, onEdit }: BreakdownSectionProps) {
  return (
    <div data-breakdown="" className="flex flex-col gap-4">
      {BREAKDOWN_LISTS.map((list) => (
        <BreakdownLines key={list} list={list} stored={lists[list]} onEdit={onEdit} />
      ))}
    </div>
  );
}

/** Where the focus goes once a changed line lands, when it fell to the page as its row was drawn again. */
type FocusAfter = 'field' | 'remove';

/** A row's key: its place and its line, so a row whose line changed is drawn anew. */
const rowKey = (index: number, line: string) => `${String(index)}:${line}`;

/** Whether the focus has fallen to the page: nothing else holds it. */
const focusFell = () => document.activeElement === null || document.activeElement === document.body;

function BreakdownLines({ list, stored, onEdit }: { list: BreakdownList; stored: StoredLines; onEdit: BreakdownSectionProps['onEdit'] }) {
  const name = t(BREAKDOWN_LABEL[list]);
  const headingId = useId();
  const errorId = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const newLine = useRef<HTMLInputElement>(null);
  const lines = useRef<HTMLUListElement>(null);
  /** Set while Enter blurs a line's field, so its blur knows the person stayed on it. */
  const savedByEnter = useRef(false);
  /**
   * The changes still landing, by row (its key), each with the line as it will be written (round 4): a Remove pressed on
   * that row meanwhile (Tab from the field, then Enter) names that line, so it lands after the change instead of finding
   * another line in its place and writing nothing.
   */
  const pending = useRef(new Map<string, string>());
  /**
   * After a change lands its row is drawn anew (a row's key is its line), so the focus that was in it falls to the page:
   * it goes to the same row's field (left with Enter) or its Remove (left with Tab), else the new-line field. Once the
   * new rows are drawn, so a turn later.
   */
  const refocus = (index: number, after: FocusAfter) => {
    window.setTimeout(() => {
      if (!focusFell()) return;
      const row = lines.current?.querySelectorAll('[data-breakdown-line]')[index];
      const target = row?.querySelector<HTMLElement>(after === 'field' ? 'input' : 'button');
      (target ?? newLine.current)?.focus();
    }, 0);
  };
  /** A line's change: refused, the field shows the stored line again. */
  const change = (input: HTMLInputElement, index: number, line: string, value: string, after: FocusAfter | null) => {
    const row = rowKey(index, line);
    pending.current.set(row, cleanLine(value));
    void onEdit(list, { kind: 'change', index, line, text: value }).then((outcome) => {
      pending.current.delete(row);
      setError(outcomeWords(outcome));
      if (putsBack(outcome) && input.isConnected) input.value = line;
      if (after !== null) refocus(index, after);
    });
  };
  const remove = (index: number, line: string) => {
    void onEdit(list, { kind: 'remove', index, line }).then((outcome) => {
      setError(outcomeWords(outcome));
    });
  };
  const add = () => {
    if (text.trim() === '') return;
    const line = text;
    setText('');
    void onEdit(list, { kind: 'add', text: line }).then((outcome) => {
      setError(outcomeWords(outcome));
      // Refused or failed, the line comes back so nothing typed is lost.
      if (putsBack(outcome)) setText(line);
      // Enter keeps the person in the new-line field for the next line, unless they've gone elsewhere meanwhile.
      if (focusFell()) newLine.current?.focus();
    });
  };
  const note = listNote(stored);
  return (
    <section data-breakdown-list={list} aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h4 id={headingId} className="sb-label">
        {name}
      </h4>
      {note !== null && <p className="text-[12px] text-text-muted">{note}</p>}
      {stored.lines.length > 0 && (
        <ul ref={lines} className="flex flex-col gap-1">
          {stored.lines.map((line, index) => (
            <li key={rowKey(index, line)} data-breakdown-line="" className="flex items-center gap-2">
              <input
                className={INPUT}
                aria-label={t('breakdown.line', { list: name, n: index + 1 })}
                defaultValue={line}
                maxLength={MAX_LINE}
                disabled={!stored.writable}
                onBlur={(event) => {
                  const value = event.currentTarget.value;
                  if (value === line) return;
                  // Left with Enter, or for its own Remove (Tab): the focus comes back to that row once it lands.
                  const to = event.relatedTarget;
                  const row = event.currentTarget.closest('li');
                  const after: FocusAfter | null = savedByEnter.current ? 'field' : to !== null && row?.contains(to) ? 'remove' : null;
                  savedByEnter.current = false;
                  change(event.currentTarget, index, line, value, after);
                }}
                onKeyDown={(event) => {
                  // Enter on a line left as it was keeps the person on it: there's nothing to save.
                  if (event.key === 'Enter' && event.currentTarget.value !== line) {
                    savedByEnter.current = true;
                    event.currentTarget.blur();
                    savedByEnter.current = false;
                  } else if (event.key === 'Escape') event.currentTarget.value = line;
                }}
              />
              <IconButton
                label={t('breakdown.remove', { line, list: name })}
                disabled={!stored.writable}
                // A press on Remove never takes the focus from a line being edited, so its blur doesn't save an edit
                // about to be removed: the removal names the stored line, and lands. Its mousedown's default (the
                // engine's focus) and its pointerdown's (the app's click focus, src/ui/clickFocus.ts) both prevented.
                onPointerDown={(event) => {
                  event.preventDefault();
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={(event) => {
                  const row = event.currentTarget.closest('li');
                  // A line being edited in another row (the press didn't take its focus) is left first, so its change is
                  // on its way before the removal and is never lost to it (round 4).
                  const editing = document.activeElement;
                  if (editing instanceof HTMLInputElement && row && !row.contains(editing) && lines.current?.contains(editing)) editing.blur();
                  // The row's field drops what was typed in it, so moving the focus away saves nothing.
                  const field = row?.querySelector('input');
                  if (field) field.value = line;
                  remove(index, pending.current.get(rowKey(index, line)) ?? line);
                  // The focus goes to the new line's field rather than falling to the page.
                  newLine.current?.focus();
                }}
              >
                <CloseGlyph />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={newLine}
          className={INPUT}
          aria-label={t('breakdown.addTo', { list: name })}
          placeholder={t('breakdown.newLine')}
          value={text}
          maxLength={MAX_LINE}
          disabled={!stored.writable}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setText(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') add();
          }}
        />
        <Button disabled={!stored.writable || text.trim() === ''} onClick={add}>
          {t('breakdown.add')}
        </Button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-[12px] text-warning dark:text-text">
          {error}
        </p>
      )}
    </section>
  );
}
