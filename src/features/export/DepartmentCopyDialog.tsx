import { useEffect, useMemo, useRef, useState } from 'react';
import { appDriver, isTauriApp } from '../../app/fileAccess';
import { showInfo, showNotice } from '../../app/notice';
import { pickCopyPath } from '../../app/projects/dialogs';
import { useProject, type ProjectState } from '../../app/projectStore';
import { editAuthor, profileStore } from '../../app/settings/profileStore';
import { projectSelfStore } from '../../app/settings/projectRole';
import { list, localizeError, t, tn, type PluralBase } from '../../core/i18n';
import { updateChoice, type CopyRow } from '../../core/model/copyUpdate';
import { DEPARTMENT_LABELS, type Department } from '../../core/model/department';
import { COPY_DEPARTMENTS, copyAvailabilityLine, copyContents, countsByType, hospitalPhones, typedContactsIn, typedPlaceName, typedPlaces, type CopyChoice } from '../../core/model/departmentCopy';
import type { RecordType, SbdRecord } from '../../core/model/record';
import { listedCopies } from '../../core/storage/departmentCopy';
import { copiesNamingAnotherFile } from '../../core/storage/fileIdentity';
import { canTrustHere, trustedCopies } from '../../core/storage/copyTrust';
import { forgetListedCopies } from '../suggestions/copiesListed';
import { useStoredMimes } from '../assets/storedMimes';
import { useCopyView } from '../department/copyOpen';
import { isFolderFile } from '../../core/model/folder';
import { scriptSensitiveFor } from '../../core/model/sharing';
import { makeCopyRoots } from './copyRoots';
import { rootsWords } from './departmentCopyFormat';
import { projectStore } from '../../app/projectStore';
import { fileName } from '../../core/storage/paths';
import { besideCopier } from '../../core/storage/besideFiles';
import { useBesideStatus } from '../assets/besideStatus';
import { copyBesideFiles } from '../../core/model/besideFile';
import { sizeLabel } from '../../core/model/attachment';

import { Button } from '../../ui/Button';
import { Toggle } from '../../ui/fields';
import { confirmAdopt, confirmRevoke, confirmTrust, CopiesList, type CopiesShown } from './CopiesList';
import { revokeListed, rowDepartments, trustRefusedWords } from './copyRevoke';
import { copyUpdateName, departmentCopyName, departmentsLabel, keptAsCameLine, scriptSwitchLine } from './departmentCopyFormat';
import { closeExportDialog } from './exportStore';
import { Modal } from './ExportDialog';
import { COPY_FORMATS } from './registry';

// Department copy… (D.1, decisions 1, 2 and 12): pick departments and the two switches, see what will be in the file
// before it is written, then Save copy… through the new-project Save dialog. Words follow decision 2: what isn't in the
// copy is "left out", and what the copy may hold but not change is "refused when changes come back"; never "locked" or
// "protected", since a file can't hide what it holds.

/** How many places of texts holding a contact the list names before "and N more". */
const NAMES_SHOWN = 5;

/** How each record type is counted in the list, in its order; a type not here isn't listed (it goes, uncounted). */
const COUNTED: readonly (readonly [RecordType, PluralBase])[] = [
  ['scene', 'count.scenes'],
  ['shot', 'count.frames'],
  ['note', 'count.notes'],
  ['character', 'count.characters'],
  ['location', 'count.locations'],
  ['person', 'count.people'],
  ['shoot_day', 'count.shootDays'],
  ['setup', 'count.setups'],
  ['plan_item', 'count.planItems'],
  ['gear_item', 'count.gearItems'],
  ['board', 'count.boards'],
  ['board_item', 'count.boardItems'],
];

/** What a beside file's state reads beside its switch (L13): found, not checked, not found, or still being checked. */
export function besideTickState(status: { exists: boolean } | null | undefined): string {
  if (status === undefined) return t('departmentCopy.besideChecking');
  if (status === null) return t('departmentCopy.besideNotChecked');
  return status.exists ? t('departmentCopy.besideFound') : t('departmentCopy.besideNotFound');
}

/** One beside file's switch, with where the file stands now, read with the switch. */
function BesideTick({ id, label, checked, disabled, onChange }: { id: string; label: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const status = useBesideStatus(id);
  const stateId = `department-copy-beside-${id}`;
  return (
    <div className="flex flex-col gap-0.5">
      <Toggle label={label} checked={checked} disabled={disabled} describedBy={`${stateId} department-copy-beside`} onChange={onChange} />
      <span id={stateId} data-copy-beside-state="" className="font-mono text-[12px]">
        {besideTickState(status)}
      </span>
    </div>
  );
}

export function DepartmentCopyDialog() {
  const project = useProject((s) => s.project);
  const records = useProject((s) => s.records);
  return <DepartmentCopyWindow project={project} records={records} />;
}

/**
 * The window itself, given the open project and its records (the dialog reads them from the store), and optionally a
 * first choice of departments, of "Leave out contact details" and of "Leave out dialogue and action" as if the person
 * had set it: what a test renders it with.
 */
export function DepartmentCopyWindow({
  project,
  records,
  initialDepartments = [],
  initialLeaveOutContacts = false,
  initialLeaveOutText = null,
}: {
  project: ProjectState['project'];
  records: Readonly<Record<string, SbdRecord>>;
  initialDepartments?: readonly Department[];
  initialLeaveOutContacts?: boolean;
  initialLeaveOutText?: boolean | null;
}) {
  const [departments, setDepartments] = useState<ReadonlySet<Department>>(new Set(initialDepartments));
  const [leaveOutContacts, setLeaveOutContacts] = useState(initialLeaveOutContacts);
  // "Leave out dialogue and action" as the person set it; null until they do, so it starts on for a Sensitive script
  // none of the copy's departments is listed for (D.7, answer 12).
  const [textChosen, setTextChosen] = useState<boolean | null>(initialLeaveOutText);
  // The beside files ticked to go with the copy (D.7 part 3b), by record id: each starts off.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [running, setRunning] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = useRef(false);
  const stopper = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      stopper.current?.abort();
    },
    [],
  );
  // The project's copies (D.6a), read from its own list when the window opens and again after a revoke.
  const [copies, setCopies] = useState<CopiesShown>(null);
  const [copiesRead, setCopiesRead] = useState(0);
  // Which copies read as trusted, and whether this file may trust one (D.5b): read with the list.
  const [trusted, setTrusted] = useState<ReadonlySet<string>>(new Set());
  const [canTrust, setCanTrust] = useState(false);
  // Whether the list names another file than this one (D.6b's additions): Update copy… is then off, and the one question
  // offered.
  const [otherRows, setOtherRows] = useState<ReadonlySet<string>>(new Set());
  const otherFile = otherRows.size > 0;
  // A trust step is written with the list (meta, not records): ⌘Z and ⌘⇧Z of one change no record, so the list is read
  // again whenever a change reaches the file.
  const savedAt = useProject((s) => s.savedAt);
  const file = project?.file ?? null;
  useEffect(() => {
    if (file === null) return;
    let live = true;
    void Promise.all([
      listedCopies(file).catch((): 'unreadable' => 'unreadable'),
      trustedCopies(file).catch(() => new Set<string>()),
      canTrustHere(file).catch(() => false),
      copiesNamingAnotherFile(file).catch(() => new Set<string>()),
    ]).then(([rows, trustedNow, here, other]) => {
      // Closed, or another project opened meanwhile: its list is its own.
      if (!live) return;
      setCopies(rows);
      setTrusted(trustedNow);
      setCanTrust(here);
      setOtherRows(other);
    });
    return () => {
      live = false;
    };
  }, [file, copiesRead, savedAt]);
  const projectId = project?.projectId ?? null;
  const inCopy = useCopyView((v) => v.state.kind === 'copy' && v.project !== null && v.project === project);
  const picked = COPY_DEPARTMENTS.filter((d) => departments.has(d));
  const scriptSensitive = projectId !== null && picked.length > 0 && scriptSensitiveFor(records, projectId, picked);
  const leaveOutText = textChosen ?? scriptSensitive;
  const choice: CopyChoice = useMemo(
    () => ({ departments: COPY_DEPARTMENTS.filter((d) => departments.has(d)), leaveOutContacts, leaveOutText }),
    [departments, leaveOutContacts, leaveOutText],
  );
  // The list before the file: worked out by the same function the file is written from.
  // Stored files' kinds by their bytes (D.7 review, L1), for the list of files kept as they came.
  const stored = useStoredMimes();
  const contents = useMemo(
    () => (projectId === null || choice.departments.length === 0 ? null : copyContents(records, projectId, choice, stored ?? undefined)),
    [records, projectId, choice, stored],
  );
  // The beside files that go (D.7 part 3b), each with its name and size, to tick for copying beside the copy.
  const besideGoing = useMemo(() => (contents ? copyBesideFiles(contents.records, records) : []), [contents, records]);
  // Texts that go as typed and hold a phone number or an email (Kevin, Dec 8): named by where they are, never by what.
  const typed = useMemo(() => (contents ? typedContactsIn(contents, records) : []), [contents, records]);
  const format = COPY_FORMATS[0];
  if (!project || !format) return null;
  const counts = contents ? countsByType(contents) : new Map<RecordType, { all: number; own: number }>();
  const keptLine = contents ? keptAsCameLine(contents, leaveOutContacts) : null;
  const scriptLine = scriptSwitchLine(scriptSensitive, leaveOutText, choice);
  // Assets' files apart (D.7): what's left is pictures and videos.
  const files = contents ? contents.records.filter((r) => r.type === 'media' && isFolderFile(records, r)).length : 0;
  const media = contents ? contents.records.filter((r) => r.type === 'media').length - contents.issuedSheets - files : 0;
  const shared = [
    ...COUNTED.flatMap(([type, base]) => {
      const n = (counts.get(type)?.all ?? 0) - (counts.get(type)?.own ?? 0);
      return n > 0 ? [tn(base, n)] : [];
    }),
    ...(contents && contents.issuedSheets > 0 ? [tn('departmentCopy.issuedSheets', contents.issuedSheets)] : []),
    ...(media > 0 ? [tn('departmentCopy.media', media)] : []),
    ...(files > 0 ? [tn('departmentCopy.files', files)] : []),
  ];
  const own = COUNTED.flatMap(([type, base]) => {
    const n = counts.get(type)?.own ?? 0;
    return n > 0 ? [tn(base, n)] : [];
  });
  const none = choice.departments.length === 0;
  // What still goes when no contact line does: the nearest hospital's phone (always) and texts that go as typed (Kevin,
  // Dec 8). The texts are counted; their places named once each, five at most.
  const hospitals = contents ? hospitalPhones(contents) : 0;
  // Places that read the same (several untitled ones, two locations of one name) are named once, with how many.
  const times = new Map<string, number>();
  for (const place of typedPlaces(typed)) {
    const shown = typedPlaceName(place) || t('departmentCopy.unnamed');
    times.set(shown, (times.get(shown) ?? 0) + 1);
  }
  const places = [...times].map(([name, n]) => tn('departmentCopy.nameTimes', n, { name }));
  const named = places.length > NAMES_SHOWN ? [...places.slice(0, NAMES_SHOWN), tn('departmentCopy.moreNames', places.length - NAMES_SHOWN)] : places;
  const typedLine = typed.length > 0 ? tn('departmentCopy.exceptTyped', typed.length, { names: list(named) }) : null;
  const except = [...(hospitals > 0 ? [tn('departmentCopy.exceptHospital', hospitals)] : []), ...(typedLine !== null ? [typedLine] : [])];

  const close = () => {
    stopper.current?.abort();
    closeExportDialog();
  };

  /** Save copy… for the departments picked, or Update copy… for a listed copy (D.6a): the same Save dialog and writer. */
  const save = async (update?: CopyRow) => {
    if (busy.current || (none && update === undefined)) return;
    // Never from a file the list doesn't name (D.6b's additions): its record of updates may be older than the project's.
    if (update !== undefined && otherRows.has(update.copyId)) return;
    busy.current = true;
    setFailed(null);
    setRunning(t('export.choosing'));
    const controller = new AbortController();
    stopper.current = controller;
    try {
      const stored = records[project.projectId]?.props.title;
      const title = typeof stored === 'string' ? stored : project.name;
      const named = title.trim() === '' ? project.name : title;
      // An update is named by the copy it is for and its number: the project's record of them, never what's picked here.
      const suggested = update ? copyUpdateName(named, update, update.updates + 1, new Date()) : departmentCopyName(named, choice);
      // Rust's own Save dialog, so a copy's beside files are copied only beside a path the person chose (D.7 part 3b).
      const path = await pickCopyPath(suggested, t('departmentCopy.saveTitle'));
      if (path === null || controller.signal.aborted) return;
      const writing = update ? t('departmentCopy.updating') : t('departmentCopy.writing');
      setRunning(writing);
      // The departments' roots, made in the project before the copy or update is written (D.7), each its own step.
      const roots = inCopy ? { made: [], restored: [] } : await makeCopyRoots(project.projectId, update ? update.departments : choice.departments);
      // This is me, when it names a live person in the project: who the copy says made it.
      const self = projectSelfStore.getState()[project.projectId] ?? null;
      const person = self ? records[self] : undefined;
      const madeBy = person?.type === 'person' && person.trashedAt === null && person.parentId === project.projectId ? person.id : null;
      const { what, warning, note } = await format.run({
        records,
        projectId: project.projectId,
        title,
        scope: { kind: 'project' },
        file: project.file,
        target: { label: fileName(path), write: () => Promise.reject(new Error(t('departmentCopy.noChoice'))) },
        progress: () => {
          setRunning(writing);
        },
        signal: controller.signal,
        departmentCopy: {
          choice: update ? updateChoice(update) : choice,
          driver: appDriver,
          path,
          madeBy,
          author: editAuthor(profileStore.getState()),
          ...(update ? { update: { copyId: update.copyId } } : {}),
          // Only the ticked files that still go with this copy; an update never carries a file.
          ...(update ? {} : { beside: { ids: besideGoing.filter((b) => ticked.has(b.id)).map((b) => b.id), copier: besideCopier(isTauriApp) } }),
        },
      });
      closeExportDialog();
      const said = [t('export.done', { what, label: fileName(path) }), ...(note ? [note] : []), ...rootsWords(roots)].join(' ');
      // A stored file left out as damaged: a warning, so it reads as one and stays until it's dismissed.
      if (warning) showNotice(t('export.doneWarning', { said, warning }));
      else showInfo(said);
    } catch (error) {
      if (!controller.signal.aborted) setFailed(t('export.failed', { reason: localizeError(error instanceof Error ? error.message : String(error)) }));
      // An update reserves its number before its file is written (L2): a failed one still counts, so the list is read
      // again (L14).
      if (update) setCopiesRead((n) => n + 1);
    } finally {
      if (stopper.current === controller) stopper.current = null;
      busy.current = false;
      setRunning(null);
    }
  };

  /**
   * The one question (D.6b's additions): Update copies from this file…, asked once, in plain words. Yes writes this file's
   * id into every entry and takes trust off every copy; never an op.
   */
  const adopt = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailed(null);
    try {
      if (!(await confirmAdopt())) return;
      const done = await projectStore.getState().adoptFile();
      setCopiesRead((n) => n + 1);
      forgetListedCopies();
      if (done) showInfo(t('departmentCopy.adoptDone'), { step: true });
      else setFailed(t('departmentCopy.adoptFull'));
    } catch (error) {
      // Said in words, never left unhandled.
      setFailed(t('export.failed', { reason: localizeError(error instanceof Error ? error.message : String(error)) }));
    } finally {
      busy.current = false;
    }
  };

  /** Revoke (D.6a): asked first, then the project's entry for the copy is marked; never an op, so never undone. */
  const revoke = async (row: CopyRow) => {
    if (busy.current) return;
    busy.current = true;
    setFailed(null);
    try {
      if (!(await confirmRevoke(row))) return;
      const done = await revokeListed(project.file, row, new Date());
      setCopiesRead((n) => n + 1);
      // The review reads the list again: a revoked copy's pending changes are marked so (D.5b).
      forgetListedCopies();
      if (done.ok) showInfo(done.said);
      else setFailed(done.failed);
    } finally {
      busy.current = false;
    }
  };

  /** Trust this copy… or Stop trusting (D.5b): asked first, then one step in History that ⌘Z takes back. */
  const trust = async (row: CopyRow, on: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setFailed(null);
    try {
      if (!(await confirmTrust(row, on))) return;
      const written = await projectStore.getState().setCopyTrust(row.copyId, on);
      setCopiesRead((n) => n + 1);
      const departments = rowDepartments(row);
      if (written) showInfo(t(on ? 'departmentCopy.trustedDone' : 'departmentCopy.stoppedTrustingDone', { departments }), { step: true });
      else setFailed(await trustRefusedWords(project.file, row, on));
    } finally {
      busy.current = false;
    }
  };

  return (
    <Modal title={t('departmentCopy.label')} onClose={close}>
      <p className="text-[13px]">{t('departmentCopy.description')}</p>
      <fieldset className="flex flex-col gap-2" disabled={running !== null}>
        <legend className="sb-label mb-1">{t('departmentCopy.departments')}</legend>
        {COPY_DEPARTMENTS.map((department) => (
          <Toggle
            key={department}
            label={DEPARTMENT_LABELS[department]}
            checked={departments.has(department)}
            disabled={running !== null}
            onChange={(on) => {
              setDepartments((before) => {
                const next = new Set(before);
                if (on) next.add(department);
                else next.delete(department);
                return next;
              });
            }}
          />
        ))}
      </fieldset>
      <div className="flex flex-col gap-1">
        <Toggle label={t('departmentCopy.leaveOutContacts')} checked={leaveOutContacts} disabled={running !== null} onChange={setLeaveOutContacts} describedBy="department-copy-contacts" />
        <p id="department-copy-contacts" className="text-[12px] text-text-muted">
          {t('departmentCopy.contactsNote')}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Toggle
          label={t('departmentCopy.leaveOutText')}
          checked={leaveOutText}
          disabled={running !== null}
          onChange={setTextChosen}
          // The Sensitive script's sentence, why it is on or what off sends, is read with the switch (review L7).
          describedBy={scriptLine !== null ? 'department-copy-text department-copy-script' : 'department-copy-text'}
        />
        <p id="department-copy-text" className="text-[12px] text-text-muted">
          {t('departmentCopy.textNote')} {t('departmentCopy.scriptNote')}
        </p>
        {scriptLine !== null && (
          <p id="department-copy-script" className="text-[13px] font-semibold" data-copy-script-sensitive="">
            {scriptLine}
          </p>
        )}
      </div>
      <section aria-labelledby="department-copy-list" className="flex flex-col gap-1 border-[1.5px] border-text p-3" data-department-copy-list="">
        <h3 id="department-copy-list" className="sb-label">
          {t('departmentCopy.inFile')}
        </h3>
        {none ? (
          <p className="text-[13px]">{t('departmentCopy.pickOne')}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-[13px]">
            <li data-copy-own="">
              {own.length > 0
                ? t('departmentCopy.ownWith', { departments: departmentsLabel(choice), items: list(own) })
                : t('departmentCopy.own', { departments: departmentsLabel(choice) })}
            </li>
            <li data-copy-view-only="">{t('departmentCopy.viewOnly', { items: shared.length > 0 ? list(shared) : t('departmentCopy.nothingElse') })}</li>
            {/* What actually goes, counted from the copy as written: people's and locations' (the company's never goes). */}
            {/* "No phone numbers or emails" only when no contact of any kind goes (round 3, F1; an issued sheet prints them), */}
            {/* and as is only when no hospital phone and no text that goes as typed holds one (Kevin, Dec 8). */}
            {!contents || (contents.contacts.size + contents.locationContacts.size + contents.ownFields.size + contents.places.size + contents.issuedSheets === 0) ? (
              except.length > 0 ? (
                <li data-copy-contacts="" data-copy-typed-contacts={typed.length > 0 ? '' : undefined} data-copy-hospital-phones={hospitals > 0 ? '' : undefined}>
                  {t('departmentCopy.noContactsExcept', { parts: list(except) })}
                </li>
              ) : (
                <li data-copy-contacts="">{t('departmentCopy.noContacts')}</li>
              )
            ) : (
              <>
                {contents.contacts.size > 0 && <li data-copy-contacts="">{tn('departmentCopy.contacts', contents.contacts.size)}</li>}
                {contents.locationContacts.size > 0 && <li data-copy-location-contacts="">{tn('departmentCopy.locationContacts', contents.locationContacts.size)}</li>}
                {contents.ownFields.size > 0 && <li data-copy-own-fields="">{tn('departmentCopy.ownFields', contents.ownFields.size)}</li>}
                {contents.places.size > 0 && <li data-copy-places="">{tn('departmentCopy.places', contents.places.size)}</li>}
                {/* Texts that go as typed with a phone or an email are said whatever else goes (round 4). */}
                {typedLine !== null && <li data-copy-typed-contacts="">{t('departmentCopy.typedContacts', { texts: typedLine })}</li>}
              </>
            )}
            {contents && contents.videosWithoutPath > 0 && <li data-copy-videos="">{t('departmentCopy.videosWithoutPath')}</li>}
            {/* Files kept byte for byte that may hold where and when they were made, named (D.7), with the switch on. */}
            {keptLine !== null && <li data-copy-kept-as-came="">{keptLine}</li>}
            {contents && <li data-copy-availability="">{copyAvailabilityLine(contents)}</li>}
            <li data-copy-other-departments="">{t('departmentCopy.otherDepartments')}</li>
            {contents && contents.issuedSheets > 0 && <li data-copy-issued="">{t('departmentCopy.issuedAsIssued')}</li>}
            {leaveOutText && <li>{t('departmentCopy.noText')}</li>}
          </ul>
        )}
        <p className="text-[12px] text-text-muted" data-copy-left-out="">
          {t('departmentCopy.leftOutAlways')}
        </p>
      </section>
      {besideGoing.length > 0 && (
        <fieldset className="flex flex-col gap-2" disabled={running !== null} data-copy-beside="">
          <legend className="sb-label mb-1">{t('departmentCopy.besideTitle')}</legend>
          <p id="department-copy-beside" className="text-[12px] text-text-muted">
            {t('departmentCopy.besideNote')}
          </p>
          {besideGoing.map((file) => (
            <BesideTick
              key={file.id}
              id={file.id}
              label={t('departmentCopy.besideFile', { name: file.name || t('departmentCopy.unnamed'), size: sizeLabel(file.size) })}
              checked={ticked.has(file.id)}
              disabled={running !== null}
              onChange={(on) => {
                setTicked((before) => {
                  const next = new Set(before);
                  if (on) next.add(file.id);
                  else next.delete(file.id);
                  return next;
                });
              }}
            />
          ))}
        </fieldset>
      )}
      {failed !== null && (
        <p role="alert" className="sb-label inline-block self-start bg-warning px-[7px] py-1 text-paper-fixed">
          {failed}
        </p>
      )}
      {running !== null && (
        <p role="status" className="font-mono text-[12px]">
          {running}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={close}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={running !== null || none} onClick={() => void save()}>
          {t('departmentCopy.save')}
        </Button>
      </div>
      <CopiesList
        rows={copies}
        records={records}
        projectId={project.projectId}
        disabled={running !== null}
        updateOff={otherFile ? t('departmentCopy.updateOffTwin') : null}
        updateOffRows={otherRows}
        onAdopt={otherFile ? () => void adopt() : undefined}
        trusted={trusted}
        canTrust={canTrust}
        onUpdate={(row) => void save(row)}
        onRevoke={(row) => void revoke(row)}
        onTrust={(row, on) => void trust(row, on)}
      />
    </Modal>
  );
}
