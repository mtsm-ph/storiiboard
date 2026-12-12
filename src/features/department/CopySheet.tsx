import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { ask } from '../../app/ask';
import { showInfo } from '../../app/notice';
import { projectStore, useProject } from '../../app/projectStore';
import { useProjectSelf } from '../../app/settings/projectRole';
import { formatDate, list, t } from '../../core/i18n';
import { copyMaker, copyPeople, copySelf, type CopyEntry, type CopyPerson } from '../../core/model/copyEntry';
import { DEPARTMENT_LABELS, type Department } from '../../core/model/department';
import { ROLE_LABELS } from '../../core/model/role';
import { Button } from '../../ui/Button';
import { swallowClick, swallowDown } from '../../ui/doublePress';
import { InAppWindow } from '../../ui/InAppWindow';
import { closeCopySheet, copyStore, firstOpen, markSheetShown, pickCopyPerson, pickPlan, readCopyState, sheetShownAt, showCopyAbout, useCopyView } from './copyOpen';

// Opening a department's copy (D.2, decision 3), at the shell's root: the sheet that says what the copy is the first
// time it opens on this computer, with "Who are you?" from its departments' people, and the same description, read-only,
// from the status bar's tag. A copy whose entry this version can't read gets one line instead, once. A sheet closed by a
// reload or a project switch never comes back (it was remembered as it showed): This is me is then set in Cast and crew.

const departmentsText = (departments: readonly Department[]): string => list(departments.map((d) => DEPARTMENT_LABELS[d]));

/** Reads what the open project is as it opens, and shows the first open's sheet. Draws the sheet while it's up. */
export function CopyHost() {
  const project = useProject((s) => s.project);
  useEffect(() => {
    copyStore.setState({ project, state: { kind: 'none' }, sheet: null });
    if (!project) return;
    let live = true;
    void readCopyState(project.file).then((read) => {
      // A switch or a close meanwhile: what this read says is about a project no longer open.
      if (!live || projectStore.getState().project !== project) return;
      // An update not yet taken (D.6b) opens read-only and says so: never "Who are you?", which belongs to the copy itself.
      const readOnly = projectStore.getState().readOnly;
      if (readOnly !== null && read.state.kind === 'copy') {
        copyStore.setState({ project, state: read.state, sheet: null });
        showInfo(t('takeUpdate.readOnlyNote', { n: readOnly.update }));
        return;
      }
      const first = firstOpen(read);
      copyStore.setState({ project, state: read.state, sheet: first && read.state.kind === 'copy' ? 'first' : null });
      if (first && read.state.kind === 'unreadable') {
        void ask({
          title: t('copySheet.unreadableTitle'),
          text: t('copySheet.unreadable'),
          choices: [{ id: 'ok', label: t('copySheet.ok') }],
          cancel: 'ok',
        });
      }
    });
    return () => {
      live = false;
    };
  }, [project]);
  const sheet = useCopyView((v) => v.sheet);
  const state = useCopyView((v) => v.state);
  const open = useCopyView((v) => v.project);
  if (!sheet || state.kind !== 'copy' || !open) return null;
  return <CopySheet entry={state.entry} projectId={open.projectId} fallbackName={open.name} askWho={sheet === 'first'} />;
}

interface CopySheetProps {
  entry: CopyEntry;
  projectId: string;
  /** The file's name, when the project record has no title. */
  fallbackName: string;
  /** The first open's sheet asks "Who are you?"; the description from the status bar doesn't. */
  askWho: boolean;
}

function CopySheet({ entry, projectId, fallbackName, askWho }: CopySheetProps) {
  const textId = useId();
  const whoId = useId();
  const title = useProject((s) => s.records[projectId]?.props.title);
  const records = useProject((s) => s.records);
  const project = typeof title === 'string' && title.trim() !== '' ? title : fallbackName;
  const departments = departmentsText(entry.departments);
  const date = formatDate(new Date(entry.made_at), { dateStyle: 'long' });
  const maker = copyMaker(records, projectId, entry);
  // This is me is kept by the project's id, which the copy shares with its complete project: someone already named here
  // is shown, and changing them is asked, since it changes who you are in the complete project too on this computer.
  // Someone is set whenever This is me names anyone for this id, in the copy or not (added to the project after the copy
  // was made, or trashed before): either way a pick here changes who you are in the project too, so it's asked.
  const selfId = useProjectSelf(projectId);
  const drawnFor = useCopyView((v) => v.project);
  const selfSet = askWho && selfId !== null;
  const inCopy = selfSet ? copySelf(records, projectId, selfId) : null;
  const currentName = inCopy ? inCopy.fields.name || t('people.unnamed') : null;
  const [changing, setChanging] = useState(false);
  const showList = askWho && (!selfSet || changing);
  const people = showList ? copyPeople(records, projectId, entry.departments) : [];
  const someoneElse = useRef<HTMLButtonElement>(null);
  // Focus starts on Someone else, which sets no one: never on a person, where Enter would pick them. After the window's
  // own focus (a passive effect runs after its layout effect), and again when Change who I am… brings the list.
  useEffect(() => {
    if (showList) someoneElse.current?.focus();
  }, [showList]);
  // A double click on a recent project, or on Change who I am…, can land its second press on a button that has just
  // appeared here: within SWALLOW_MS that press does nothing and takes no focus (src/ui/doublePress.ts), as in ask().
  useLayoutEffect(() => {
    markSheetShown();
  }, []);
  const guarded = (act: (event: MouseEvent<HTMLButtonElement>) => void) => ({
    onMouseDown: (event: MouseEvent<HTMLButtonElement>) => {
      swallowDown(event, sheetShownAt());
    },
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (!swallowClick(event, sheetShownAt())) act(event);
    },
  });
  const pick = (person: CopyPerson) => {
    const name = person.fields.name || t('people.unnamed');
    const plan = pickPlan(selfId, currentName, person.record.id);
    const confirm =
      plan.kind === 'ask'
        ? async () =>
            (await ask({
              title: t('copySheet.changeTitle'),
              text:
                plan.current === null
                  ? t('copySheet.changeAskSomeoneElse', { project, person: name })
                  : t('copySheet.changeAsk', { current: plan.current, project, person: name }),
              choices: [
                { id: 'cancel', label: t('common.cancel') },
                { id: 'change', label: t('copySheet.changeConfirm') },
              ],
              cancel: 'cancel',
            })) === 'change'
        : undefined;
    void pickCopyPerson(projectId, person, {
      ...(confirm ? { confirm } : {}),
      // The question can stay up through a switch: then nothing is set on a project no longer on screen.
      stillOpen: () => drawnFor !== null && projectStore.getState().project === drawnFor && copyStore.getState().project === drawnFor,
      // The window goes first, so focus lands in the workspace that opens rather than back where it was.
      close: () => {
        flushSync(closeCopySheet);
      },
    });
  };
  return (
    <InAppWindow title={t('copySheet.title')} onClose={closeCopySheet} width={480} describedBy={textId} closeLabel={t('window.closePlain')}>
      <div className="flex flex-col gap-4 p-4" data-copy-sheet={askWho ? 'first' : 'about'}>
        <div id={textId} className="flex flex-col gap-2 text-[13px]">
          <p data-copy-what="">
            {maker === null ? t('copySheet.what', { project, departments, date }) : t('copySheet.whatBy', { project, departments, date, person: maker })}
          </p>
          <p>{t('copySheet.holds')}</p>
          {selfSet && !changing && <p data-copy-you="">{currentName === null ? t('copySheet.youAreSomeoneElse') : t('copySheet.youAre', { current: currentName })}</p>}
        </div>
        {askWho && !showList ? (
          // OK first, where focus starts: nothing on this sheet changes who you are without a further step.
          <div className="flex justify-end gap-2">
            <Button {...guarded(closeCopySheet)}>{t('copySheet.ok')}</Button>
            <Button
              data-copy-change=""
              {...guarded((event) => {
                // The list comes up where this was: its own second press is swallowed from now.
                markSheetShown(event.timeStamp);
                setChanging(true);
              })}
            >
              {t('copySheet.change')}
            </Button>
          </div>
        ) : askWho ? (
          <div className="flex flex-col gap-2">
            <h3 id={whoId} className="sb-label font-bold">
              {t('copySheet.whoAreYou')}
            </h3>
            <ul aria-labelledby={whoId} className="flex flex-col gap-1" data-copy-people="">
              {people.map((person) => (
                <li key={person.record.id}>
                  <button
                    type="button"
                    data-copy-person={person.record.id}
                    {...guarded(() => {
                      pick(person);
                    })}
                    className="block w-full border-[1.5px] border-text px-2 py-1 text-left text-[13px] hover:bg-surface-raised"
                  >
                    {/* Inline, so it reads and is heard as "Mara Vale, Wardrobe". */}
                    <span className="font-semibold">{person.fields.name || t('people.unnamed')}</span>
                    {person.fields.role && `, ${ROLE_LABELS[person.fields.role]}`}
                  </button>
                </li>
              ))}
              <li>
                <button
                  ref={someoneElse}
                  type="button"
                  data-copy-someone-else=""
                  {...guarded(closeCopySheet)}
                  className="flex w-full border-[1.5px] border-text px-2 py-1 text-left text-[13px] hover:bg-surface-raised"
                >
                  {t('copySheet.someoneElse')}
                </button>
              </li>
            </ul>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button {...guarded(closeCopySheet)}>{t('copySheet.ok')}</Button>
          </div>
        )}
      </div>
    </InAppWindow>
  );
}

/** The status bar's tag while a department's copy is open: what it's for, and the description on a press. */
export function CopyTag() {
  const state = useCopyView((v) => v.state);
  if (state.kind !== 'copy') return null;
  return (
    <button type="button" data-copy-tag="" aria-haspopup="dialog" onClick={showCopyAbout} className="sb-label font-mono hover:underline focus-visible:outline-offset-2">
      {t('copySheet.tag', { departments: departmentsText(state.entry.departments) })}
    </button>
  );
}
