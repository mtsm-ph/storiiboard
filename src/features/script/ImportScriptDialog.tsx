import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from '../../ui/useLocale';
import { useScrollLane } from '../../ui/scrollLane';
import { isMac } from '../../app/shell/undoShortcuts';
import { showInfo, showNotice } from '../../app/notice';
import { projectStore, useProject } from '../../app/projectStore';
import { sizeLabel } from '../../core/model/attachment';
import { pageLabel } from '../../core/model/storyboard';
import { Button } from '../../ui/Button';
import { headingOf } from '../storyboard/ScenesView';
import { selectionStore } from '../storyboard/selection';
import { closeImport, usePendingImport, type PendingImport } from './importStore';
import { planImport, type PlannedStatus } from './importScript';
import { keptTextHash, writeImport } from './keepScript';
import { projectScript } from '../../core/model/keptScript';
import { labels, list, t, tn } from '../../core/i18n';
import { scriptScenesOf } from '../../core/model/coverage';
import { sceneFields, sceneLabel } from '../../core/model/storyboard';
import type { ScriptScene } from '../../core/script/script';
import { keptText } from '../suggestions/suggestCoverage';
import { openSuggestions } from '../suggestions/suggestionsFocus';
import { planRevision, revisionCounts, revisionNotice, revisionSuggests, type RevisionStatus } from './revision';

// The script import preview (1.17): every scene the script has, with its number, heading, length and speaking
// characters, and what the import will create. Nothing is written until Import, which is one op group: one undo takes
// the whole import back. Scenes the board already has (by number) are listed and left as they are.
//
// Into a project that keeps a script already (7.11), the import is a revision: the preview shows what it suggests as one
// event (its changed, new and dropped scenes, the numbers in the Trash it leaves alone, a place only in the Trash), and
// Send to Suggestions writes the new kept script and every suggestion in one op group. Nothing on the board changes.

export function ImportScriptHost() {
  const pending = usePendingImport();
  const locale = useLocale();
  const project = useProject((s) => s.project);
  const mine = pending !== null && project?.projectId === pending.projectId && project.file.path === pending.path;
  // For the project it was opened in only: another opened meanwhile (from Finder, say) closes it.
  useEffect(() => {
    if (pending && !mine) closeImport();
  }, [pending, mine]);
  if (!pending || !mine) return null;
  // Keyed by the language too: the plan's notes are in words, worked out once per dialog.
  return <ImportScriptDialog key={`${locale}:${pending.path}:${pending.fileName}`} pending={pending} projectId={pending.projectId} />;
}

/** What a row says when its scene isn't imported. */
const LEFT_OUT: Readonly<Record<Exclude<PlannedStatus, 'new'>, string>> = labels({
  same: 'script.onBoard',
  taken: 'script.numberTaken',
  trashed: 'script.numberInTrash',
});

/** What a row of a revision says (7.11). */
const REVISION_TAG: Readonly<Record<RevisionStatus, string>> = labels({
  changed: 'script.revisionChanged',
  new: 'script.revisionNew',
  same: 'script.onBoard',
  taken: 'script.numberTaken',
  trashed: 'script.numberInTrash',
});

function ImportScriptDialog({ pending, projectId }: { pending: PendingImport; projectId: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const table = useRef<HTMLDivElement>(null);
  useScrollLane(table);
  const records = useProject((s) => s.records);
  const [importing, setImporting] = useState(false);
  const plan = useMemo(() => planImport(records, projectId, pending.script), [records, projectId, pending.script]);
  const fresh = plan.scenes.filter((s) => s.status === 'new');
  const undoKey = isMac() ? '⌘Z' : 'Ctrl+Z';
  // A revision with the same headings and other words (7.7): no new scene, yet its text is kept as the latest revision.
  // Its hash is worked out once; until then (and over 5 MB, which isn't kept) it counts as the same text.
  const [textHash, setTextHash] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void keptTextHash(pending.text)
      .then((hash) => {
        if (live) setTextHash(hash);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [pending.text]);
  const liveFile = useMemo(() => projectScript(records, projectId)?.props.file ?? null, [records, projectId]);
  // A revision (7.11): the project keeps a script. Its previous scenes are read once, from its text (undefined: reading).
  const revising = liveFile !== null;
  const [previous, setPrevious] = useState<{ file: unknown; scenes: ScriptScene[] | null } | undefined>(undefined);
  useEffect(() => {
    if (!revising) return;
    let live = true;
    const state = projectStore.getState();
    if (!state.project) return;
    void keptText(state.project.file, state.records, projectId).then((kept) => {
      if (live) setPrevious({ file: liveFile, scenes: kept ? scriptScenesOf(kept) : null });
    });
    return () => {
      live = false;
    };
  }, [revising, liveFile, projectId]);
  const previousRead = previous !== undefined && previous.file === liveFile;
  const revision = useMemo(
    () => (revising && previousRead ? planRevision(records, projectId, pending.script, previous.scenes) : null),
    [revising, previousRead, records, projectId, pending.script, previous],
  );
  const suggests = revision !== null && revisionSuggests(revision);
  const textOnly = (revising ? revision !== null && !suggests : fresh.length === 0) && textHash !== null && textHash !== liveFile;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => {
      if (element?.open) element.close();
    };
  }, []);

  const run = () => {
    setImporting(true);
    // Planned again from the records as they are when it lands, so an edit made meanwhile is never undone by it; the
    // script's text is kept in the same op group as its scenes (7.7), so one undo takes both.
    void writeImport(projectStore, projectId, pending)
      .then(({ written, made, tooBig, scriptKept, hadScript, revision: sent }) => {
        closeImport();
        if (!written) return;
        if (sent) {
          // A revision (7.11): its suggestions are reviewed in the Suggestions tile, which opens on them. A text over 5 MB
          // isn't kept, and the notice says so.
          if (sent.groupId !== null) openSuggestions(sent.groupId, projectId);
          const notice = revisionNotice(sent, { scriptKept, tooBig, name: pending.fileName, undo: undoKey });
          if (notice !== null) showInfo(notice, { step: true });
          return;
        }
        if (made.length === 0) {
          if (scriptKept) showInfo(t('script.revisionKept', { name: pending.fileName, undo: undoKey }), { step: true });
          return;
        }
        selectionStore.getState().selectScene(made[0] ?? null);
        const words = { scenes: tn('count.scenes', made.length), name: pending.fileName, undo: undoKey };
        const notKept = hadScript ? 'script.importedNotKeptEarlierStays' : 'script.importedNotKept';
        showInfo(tooBig === null ? t('script.imported', words) : t(notKept, { ...words, size: sizeLabel(tooBig) }), { step: true });
      })
      .catch(showNotice)
      .finally(() => {
        setImporting(false);
      });
  };

  const counts = [
    tn('script.newScenes', fresh.length),
    plan.locations.created.length > 0 ? tn('script.newLocations', plan.locations.created.length) : null,
    plan.locations.linked.length > 0 ? tn('script.locationsInProject', plan.locations.linked.length) : null,
    plan.characters.created.length > 0 ? tn('script.newCharacters', plan.characters.created.length) : null,
    plan.characters.linked.length > 0 ? tn('script.charactersInProject', plan.characters.linked.length) : null,
  ].filter((part) => part !== null);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        // While it's being written, it finishes: closing then would leave it half said.
        if (!importing) closeImport();
      }}
      className="m-auto max-h-[calc(100vh-48px)] w-[760px] max-w-[calc(100vw-32px)] border-[1.5px] border-text bg-surface p-0 text-text backdrop:bg-text/40"
    >
      <div className="flex max-h-[calc(100vh-52px)] flex-col gap-3 p-4">
        <h2 id={titleId} className="text-[20px] font-bold">
          {revising
            ? t('script.revisionTitle', { name: pending.script.title ?? pending.fileName })
            : t('script.importTitle', { name: pending.script.title ?? pending.fileName })}
        </h2>
        {pending.windows1252 && <p className="text-[13px]">{t('script.windows1252')}</p>}
        {!revising && <p className="text-[13px]">{counts.join(' · ')}</p>}
        {(revising ? revision !== null && !suggests : fresh.length === 0) && <p className="text-[13px]">{t('importScriptDialog.everySceneInThisScript')}</p>}
        {revising && revision === null && <p className="text-[13px]">{t('script.revisionReading')}</p>}
        {revision !== null && (
          <div data-testid="script-revision" className="flex flex-col gap-1 text-[13px]">
            <p className="font-bold">{t('script.revisionCounts', revisionCounts(revision))}</p>
            {!revision.previousRead && <p>{t('script.revisionNoPrevious')}</p>}
            {revision.dropped.length > 0 && (
              <p>{t('script.revisionDropped', { scenes: list(revision.dropped.map((scene) => sceneLabel(sceneFields(scene.props).number))) })}</p>
            )}
            {revision.inTrash.length > 0 && (
              <p>{tn('script.revisionInTrash', revision.inTrash.length, { scenes: list(revision.inTrash.map((number) => sceneLabel(number))) })}</p>
            )}
            {revision.trashedPlaces.length > 0 && <p>{t('script.revisionTrashedPlace', { places: list(revision.trashedPlaces) })}</p>}
            {suggests && <p>{t('script.revisionReview')}</p>}
          </div>
        )}
        {textOnly && <p className="text-[13px]">{t('script.textOnly')}</p>}
        <div ref={table} className="min-h-0 overflow-auto border border-border">
          <table className="w-full border-collapse text-left text-[13px]">
            <caption className="sr-only">{t('importScriptDialog.scenesInTheScript')}</caption>
            <thead>
              <tr className="sb-label border-b border-border">
                <th scope="col" className="px-2 py-1.5 font-normal">
                  {t('importScriptDialog.sc')}
                </th>
                <th scope="col" className="px-2 py-1.5 font-normal">
                  {t('importScriptDialog.heading')}
                </th>
                <th scope="col" className="px-2 py-1.5 font-normal">
                  {t('importScriptDialog.length')}
                </th>
                <th scope="col" className="px-2 py-1.5 font-normal">
                  {t('importScriptDialog.speaking')}
                </th>
              </tr>
            </thead>
            <tbody>
              {(revision?.rows ?? plan.scenes).map((row, index) => {
                const { scene, number } = row;
                const note = 'note' in row && typeof row.note === 'string' ? row.note : null;
                const tag = revision ? REVISION_TAG[row.status] : row.status !== 'new' ? LEFT_OUT[row.status as Exclude<PlannedStatus, 'new'>] : null;
                return (
                // Scenes have no id until they're made; the script's order is their identity here.
                <tr key={index} className="border-b border-border align-top last:border-b-0">
                  <td className="px-2 py-1.5 font-mono font-bold whitespace-nowrap">{number}</td>
                  <td className="px-2 py-1.5">
                    {headingOf({
                      number,
                      name: scene.otherTime ? t('script.placeAndTime', { place: scene.location, time: scene.otherTime }) : scene.location,
                      intExt: scene.intExt,
                      dayNight: scene.dayNight,
                      locationId: null,
                      pageEighths: scene.eighths,
                      numbersLocked: false,
                      characterIds: [],
                    })}
                    {tag !== null && <span className="sb-label ml-2 border border-text px-1">{tag}</span>}
                    {note && <span className="block text-[12px]">{t('script.noteNumbered', { note, number })}</span>}
                  </td>
                  <td className="px-2 py-1.5 font-mono whitespace-nowrap">{pageLabel(scene.eighths)}</td>
                  <td className="px-2 py-1.5">{scene.characters.join(', ') || '—'}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] text-text-muted">
          {pending.fileName.toLowerCase().endsWith('.fdx') ? t('script.rulesFdx') : t('script.rules')}
        </p>
        <p className="text-[12px] text-text-muted">{t('script.googleDoc')}</p>
        {suggests && <p className="text-[12px]">{t('script.revisionRestore')}</p>}
        <div className="flex justify-end gap-2">
          <Button disabled={importing} onClick={closeImport}>
            {t('importScriptDialog.cancel')}
          </Button>
          <Button variant="primary" disabled={(revising ? !suggests : fresh.length === 0) && !textOnly ? true : importing} onClick={run}>
            {revising
              ? suggests
                ? t('script.revisionSend')
                : textOnly
                  ? t('script.importText')
                  : t('script.nothingToImport')
              : fresh.length > 0
              ? t('script.importCount', { scenes: tn('count.scenes', fresh.length) })
              : textOnly
                ? t('script.importText')
                : t('script.nothingToImport')}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
