import { useMemo, useState } from 'react';
import { t } from '../../core/i18n';
import type { SbdRecord } from '../../core/model/record';
import { scriptSensitiveFor } from '../../core/model/sharing';
import { dayLabel, projectShootDays } from '../../core/model/shootDay';
import { WEB_SECTIONS, type WebPageChoice, type WebSection } from '../../core/model/webPage';
import { loadSettings, saveSettings } from '../../core/storage/settings';
import { Select, Toggle } from '../../ui/fields';
import { webPageContents, type WebPageContents } from './webPage/contents';

// Export as a web page, the window's part: the sections, the day, the two switches and what will be in the
// file, shown in Export when the web page is chosen. The sections and "Leave out every phone and email" are remembered on
// this computer (never in a preset: a preset is stored in the project); the day and "Leave out dialogue and action" are
// for this export only. The list comes from webPageContents, the same records the run writes the page from.

type Records = Readonly<Record<string, SbdRecord>>;

/** What a test starts the window with, as if the person had set it. */
export interface WebPageInitial {
  sections?: readonly WebSection[];
  dayId?: string | null;
  leaveOutContacts?: boolean;
  leaveOutText?: boolean | null;
}

export interface WebPageState {
  choice: WebPageChoice;
  /** Null while the web page isn't the format chosen: nothing is worked out. */
  contents: WebPageContents | null;
  /** The project's live days, each with its label. */
  days: { id: string; label: string }[];
  scriptSensitive: boolean;
  setSection: (section: WebSection, on: boolean) => void;
  setDay: (dayId: string | null) => void;
  setLeaveOutContacts: (on: boolean) => void;
  setLeaveOutText: (on: boolean) => void;
}

/**
 * The window's choices and what they hold; `active` false while another format is chosen, so nothing is read. `title` is
 * the run's (exportTitle): the page prints it.
 */
export function useWebPageOptions(records: Records, projectId: string | null, active: boolean, title: string, initial: WebPageInitial = {}): WebPageState {
  const [sections, setSections] = useState<ReadonlySet<WebSection>>(() => new Set(initial.sections ?? loadSettings().webPageSections));
  const [pickedDay, setPickedDay] = useState<string | null>(initial.dayId ?? null);
  const [leaveOutContacts, setContacts] = useState(() => initial.leaveOutContacts ?? loadSettings().webPageLeaveOutContacts);
  // As the person set it; null until they do, so it starts on for a Sensitive script (the page is for nobody's department).
  const [textChosen, setTextChosen] = useState<boolean | null>(initial.leaveOutText ?? null);

  const days = useMemo(
    () => (active && projectId !== null ? projectShootDays(records, projectId).map((day) => ({ id: day.record.id, label: dayLabel(day) })) : []),
    [active, records, projectId],
  );
  // A day that goes while the window is open falls back to every day.
  const dayId = pickedDay !== null && days.some((day) => day.id === pickedDay) ? pickedDay : null;
  const scriptSensitive = useMemo(() => active && projectId !== null && scriptSensitiveFor(records, projectId, []), [active, records, projectId]);
  const leaveOutText = textChosen ?? scriptSensitive;
  const choice: WebPageChoice = useMemo(() => ({ sections, dayId, leaveOutContacts, leaveOutText }), [sections, dayId, leaveOutContacts, leaveOutText]);
  // Once per change to what it reads, never on a progress tick: a big project is read whole.
  const contents = useMemo(() => (active && projectId !== null ? webPageContents(records, projectId, choice, title) : null), [active, records, projectId, choice, title]);

  return {
    choice,
    contents,
    days,
    scriptSensitive,
    setSection: (section, on) => {
      const next = new Set(sections);
      if (on) next.add(section);
      else next.delete(section);
      setSections(next);
      saveSettings({ webPageSections: WEB_SECTIONS.filter((s) => next.has(s)) });
    },
    setDay: setPickedDay,
    setLeaveOutContacts: (on) => {
      setContacts(on);
      saveSettings({ webPageLeaveOutContacts: on });
    },
    setLeaveOutText: setTextChosen,
  };
}

const SECTION_LABEL: Readonly<Record<WebSection, () => string>> = {
  schedule: () => t('webPage.section.schedule'),
  callSheets: () => t('webPage.section.callSheets'),
  storyboard: () => t('webPage.section.storyboard'),
  plans: () => t('webPage.section.plans'),
};

/** The window's controls and its list, in the kit's own controls (those the Department copy window uses). */
export function WebPageOptions({ state, disabled }: { state: WebPageState; disabled: boolean }) {
  const { choice, contents, days, scriptSensitive } = state;
  const textShown = choice.sections.has('storyboard') && contents?.text === true;
  const scriptLine = textShown && scriptSensitive ? t(choice.leaveOutText ? 'webPage.scriptSensitiveOn' : 'webPage.scriptSensitive') : null;
  return (
    <>
      <fieldset className="flex flex-col gap-2" disabled={disabled} data-web-page-sections="">
        <legend className="sb-label mb-1">{t('webPage.sections')}</legend>
        <div className="grid grid-cols-2 gap-x-6 gap-y-2">
          {WEB_SECTIONS.map((section) => (
            <Toggle
              key={section}
              label={SECTION_LABEL[section]()}
              checked={choice.sections.has(section)}
              disabled={disabled}
              onChange={(on) => {
                state.setSection(section, on);
              }}
            />
          ))}
        </div>
      </fieldset>
      {days.length > 0 && (
        <Select
          label={t('webPage.days')}
          value={choice.dayId ?? ''}
          disabled={disabled}
          onChange={(event) => {
            const next = event.currentTarget.value;
            state.setDay(next === '' ? null : next);
          }}
        >
          <option value="">{t('webPage.everyDay')}</option>
          {days.map((day) => (
            <option key={day.id} value={day.id}>
              {day.label}
            </option>
          ))}
        </Select>
      )}
      <Toggle label={t('webPage.leaveOutContacts')} checked={choice.leaveOutContacts} disabled={disabled} onChange={state.setLeaveOutContacts} />
      {textShown && (
        <div className="flex flex-col gap-1">
          <Toggle
            label={t('departmentCopy.leaveOutText')}
            checked={choice.leaveOutText}
            disabled={disabled}
            onChange={state.setLeaveOutText}
            // The Sensitive script's sentence, why it is on or what off sends, is read with the switch.
            describedBy={scriptLine !== null ? 'web-page-text web-page-script' : 'web-page-text'}
          />
          <p id="web-page-text" className="text-[12px] text-text-muted">
            {t('departmentCopy.textNote')}
          </p>
          {scriptLine !== null && (
            <p id="web-page-script" className="text-[13px] font-semibold" data-web-page-script-sensitive="">
              {scriptLine}
            </p>
          )}
        </div>
      )}
      {contents && (
        <section aria-labelledby="web-page-list" className="flex flex-col gap-1 border-[1.5px] border-text p-3" data-web-page-list="">
          <h3 id="web-page-list" className="sb-label">
            {t('departmentCopy.inFile')}
          </h3>
          <ul className="flex flex-col gap-1 text-[13px]">
            {contents.lines.map((line) => (
              <li key={line.key} data-web-page-line={line.key}>
                {line.text}
              </li>
            ))}
          </ul>
        </section>
      )}
      {contents && !contents.something && (
        // Nothing chosen, or nothing to show for the choice: Save… is off, and this says why, as an empty plan export does.
        <p role="alert" className="sb-label inline-block self-start bg-warning px-[7px] py-1 text-paper-fixed" data-web-page-nothing="">
          {t('webPage.nothing')}
        </p>
      )}
    </>
  );
}
