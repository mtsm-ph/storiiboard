import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isPaperChoice, loadSettings, saveSettings } from '../../core/storage/settings';
import { setPaperChoice, usePaper, usePaperChoice } from '../../app/paper';
import { usePlanUnit } from '../../app/planUnits';
import type { PlanUnit } from '../../core/model/length';
import { isTauriApp } from '../../app/fileAccess';
import { showInfo, showNotice } from '../../app/notice';
import { useProject } from '../../app/projectStore';
import { sceneLabel } from '../../core/model/storyboard';
import { chooseExportFile, chooseExportFolder, type ExportTarget } from '../../core/storage/exportFiles';
import { Button } from '../../ui/Button';
import { InAppWindow } from '../../ui/InAppWindow';
import { NoticeBar } from '../../app/NoticeBar';
import { Select, Toggle } from '../../ui/fields';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { board } from '../storyboard/board';
import { headingOf } from '../storyboard/ScenesView';
import { boardTitle } from '../moodboards/boards';
import { isDeck, pagesOf } from '../moodboards/pages';
import { closeExportDialog, useExportDeck, useExportDialog, useExportFormatId, useExportPlan, useExportSwatches } from './exportStore';
import { groupName } from '../birdseye/plan/library';
import { exportTitle } from './names';
import { nothingWords, planExportName } from './planExport';
import { PRINT_DEPARTMENTS, type PlanDepartments } from './planPages';
import { DAY_PLAN_FORMATS, DECK_FORMATS, FORMATS, PLAN_FORMATS, SWATCH_FORMATS } from './registry';
import { swatchSet } from './swatchSet';
import type { ExportScope } from './scope';
import { POSITION_LABEL, readWatermark } from './watermark';
import { WatermarkDialog } from './WatermarkDialog';
import { DepartmentCopyDialog } from './DepartmentCopyDialog';
import { useWebPageOptions, WebPageOptions } from './WebPageOptions';
import { webPageFileName } from './webPageFormat';
import { localizeError, pluralKey, t, tn } from '../../core/i18n';
import { Trans } from '../../ui/Trans';

// Export Project (1.24, the project menu): a format from the registry, the whole project or one scene, then where it
// goes (the Save dialog for a file, a folder for a set). Exports leave out the Trash, but for Project data (JSON),
// which is the project itself (2.9). The watermark, when the format carries one, is shown here and set in Watermark
// Settings. A running export can be stopped; what it wrote stays.

export function ExportHost() {
  const open = useExportDialog();
  const project = useProject((s) => s.project);
  if (!open || !project) return null;
  if (open === 'departmentCopy') return <DepartmentCopyDialog key={project.projectId} />;
  return open === 'export' ? <ExportDialog key={project.projectId} /> : <WatermarkDialog key={project.projectId} />;
}

/** Export and Watermark Settings, each in a window of the app's own (polish B). */
export function Modal({ title, onClose, width, children }: { title: string; onClose: () => void; width?: number; children: ReactNode }) {
  return (
    <InAppWindow title={title} onClose={onClose} {...(width === undefined ? {} : { width })}>
      <NoticeBar />
      <div className="flex flex-col gap-4 p-4">{children}</div>
    </InAppWindow>
  );
}

/** Export's window width, px: Export Project's seven formats in rows of four, every name whole. */
const EXPORT_WIDTH = 640;

/** The status while the system's Save or folder dialog is open: Cancel still reads Cancel then, not Stop. */
const CHOOSING = 'choosing';

/**
 * Why an export failed, for the dialog. A set of files says how far it got and where, since what it wrote stays: the
 * person needs to know which frames to find, or to clear, before they try again. Counted in files written, not frames
 * drawn: a PDF draws every frame before it writes its one file, so one that failed had written nothing.
 */
function failureMessage(error: unknown, written: number, total: number, label: string): string {
  const reason = localizeError(error instanceof Error ? error.message : String(error));
  if (label === '') return t('export.failed', { reason });
  if (written === 0) return t('export.failedTo', { label, reason });
  return t('export.failedPartway', { written, total, label, reason });
}

function ExportDialog() {
  const project = useProject((s) => s.project);
  const records = useProject((s) => s.records);
  // From a deck's Export button (5.6a) the dialog is for that deck: its own formats, no scenes.
  const deckId = useExportDeck();
  const deckBoard = deckId ? records[deckId] : undefined;
  const deck = deckBoard !== undefined && isDeck(deckBoard) && deckBoard.trashedAt === null ? deckBoard : null;
  // From a palette's or the brand kit's Export swatches (5.6b) it is for those colours: the PNG strip and the .ase.
  const swatches = useExportSwatches();
  // From the Plan tile's Export menu or a day's Plans (PDF) (6.10) it is for that setup, scene or day: the plan formats.
  const plan = useExportPlan();
  const askedFormat = useExportFormatId();
  const formats = swatches ? SWATCH_FORMATS : plan ? (plan.kind === 'day' ? DAY_PLAN_FORMATS : PLAN_FORMATS) : deckId ? DECK_FORMATS : FORMATS;
  const manyFormats = formats.length > 5;
  const [formatId, setFormatId] = useState(askedFormat !== null && formats.some((f) => f.id === askedFormat) ? askedFormat : (formats[0]?.id ?? ''));
  // A plan's paper is the call sheet's choice (4.6), by region unless set; the underlay and the grid print unless turned off.
  const paperChoice = usePaperChoice();
  const paper = usePaper();
  const [planUnderlay, setPlanUnderlay] = useState(true);
  const [planGrid, setPlanGrid] = useState(true);
  // What a plan prints (6.17): everything, one department's print or each department's; as the underlay and the grid, a
  // choice for this export only, never remembered and never in the project.
  const [planDepartments, setPlanDepartments] = useState<PlanDepartments>('everything');
  // Units on paper (Kevin, Nov 18): this computer's plan units to start with, and the scale bar in both if asked; for
  // this export only, as the underlay and the grid, never remembered and never in the project.
  const computerUnit = usePlanUnit();
  const [planUnit, setPlanUnit] = useState<PlanUnit>(computerUnit);
  const [planBothBars, setPlanBothBars] = useState(false);
  const [pixelRatio, setPixelRatio] = useState<'1' | '2'>('1');
  const [sceneId, setSceneId] = useState('');
  // Remembered on this computer, as last chosen (polish PP).
  const [scenePalettes, setScenePalettes] = useState(() => loadSettings().pdfScenePalettes);
  const [running, setRunning] = useState<string | null>(null);
  // Why the last run failed, said here: the shell's notice sits under the modal's backdrop, inert and unannounced.
  const [failed, setFailed] = useState<string | null>(null);
  const stopper = useRef<AbortController | null>(null);
  // One export at a time. A ref, not state: a second click can land before React re-renders the button disabled
  // (a double click while the native dialog is still on its way), and a second run would take over `stopper`, so
  // Stop would end the wrong one while the other kept writing.
  const busy = useRef(false);
  // The dialog gone for any reason (another project opened in place) stops what it was running.
  useEffect(
    () => () => {
      stopper.current?.abort();
    },
    [],
  );
  // Worked out once per change to the records, not on every render: a PNG export re-renders the dialog after each
  // frame to say how far it got, and on a feature-size board this was a second or more of work per frame, on the
  // main thread, which Stop and Escape had to wait behind. The dialog is modal, so the records hold still meanwhile.
  const projectId = project?.projectId ?? null;
  const scenes = useMemo(() => (projectId === null ? [] : board(records, projectId)), [records, projectId]);
  const format = formats.find((f) => f.id === formatId) ?? formats[0];
  const whole = format?.wholeProject === true;
  const scene = whole ? null : (scenes.find((s) => s.record.id === sceneId) ?? null);
  const scopeSceneId = scene?.record.id ?? null;
  const scope: ExportScope = useMemo(() => (scopeSceneId === null ? { kind: 'project' } : { kind: 'scene', sceneId: scopeSceneId }), [scopeSceneId]);
  const plans = format?.options?.plan === true;
  // How many plans the export would print (6.10), from the format's own list, the one its run prints: once per change to
  // what it depends on, not on every progress tick. None is said, and nothing is written.
  const planCount = useMemo(
    () => (plans && format.planViews && projectId !== null ? format.planViews(records, projectId, plan ?? undefined, scope, planDepartments).length : 0),
    [plans, format, records, projectId, plan, scope, planDepartments],
  );
  // Why there is nothing to print (6.17): no plan, or a department with nothing on them; worked out only when the count
  // is none, and once per change to what it reads (6.17 review), by the very words a run refuses with.
  const nothing = useMemo(
    () => (plans && projectId !== null && planCount === 0 ? nothingWords(format, records, projectId, plan ?? undefined, scope, planDepartments) : ''),
    [plans, format, records, projectId, plan, scope, planDepartments, planCount],
  );
  // The web page: its sections, day and switches, and what the file will hold, worked out only while it is chosen.
  const webPageOn = format?.options?.webPage === true;
  // Every export's title (exportTitle): the web page's list reads the title the page prints, a phone in a file's name too.
  const projectName = project?.name ?? '';
  const projectProps = projectId === null ? undefined : records[projectId]?.props;
  const runTitle = exportTitle(projectProps, projectName);
  const webPage = useWebPageOptions(records, projectId, webPageOn, runTitle);
  const webPageNothing = webPageOn && webPage.contents !== null && !webPage.contents.something;
  // A PNG of each department is a folder of pictures (6.17); every other choice writes what the format always writes.
  const output = format ? (plans && format.outputFor ? format.outputFor(planDepartments) : format.output) : 'file';
  if (!project) return null;
  const props = records[project.projectId]?.props;
  const projectTitle = runTitle;
  const colours = swatches ? swatchSet(records, project.projectId, swatches) : null;
  // A deck's files are named for the deck, a palette's for its scene and the brand kit's for its company.
  const title = swatches ? (colours?.name ?? projectTitle) : deck ? boardTitle(deck) : projectTitle;
  const pageCount = deck ? pagesOf(records, deck.id).length : 0;
  // A deck with no pages has nothing to print: the formats are off, with the reason said.
  const noPages = deckId !== null && pageCount === 0;
  const noColours = swatches !== null && (colours?.hexes.length ?? 0) === 0;
  const watermark = readWatermark(props);
  const carries = watermark !== null && format?.watermark !== undefined && watermark.appliesTo.includes(format.watermark);
  const frames = (scene ? [scene] : scenes).reduce((n, s) => n + s.shots.length, 0);
  const noPlans = plans && planCount === 0;

  const stop = () => {
    stopper.current?.abort();
    closeExportDialog();
  };

  const run = async () => {
    if (!format || busy.current) return;
    busy.current = true;
    // A plan's file is named as its run names it (planExportName), so the Save dialog offers the name that is written.
    const name = plans
      ? planExportName(format, { title, records, scope, planDepartments, ...(plan ? { plan } : {}) })
      : webPageOn
        ? webPageFileName(title, records, webPage.choice.dayId)
        : format.name(title, scene?.fields.number ?? null);
    const controller = new AbortController();
    stopper.current = controller;
    // Files actually written, not frames drawn: the PDF draws every frame before it writes its one file, so a PDF
    // stopped at frame 2 of 2 had written nothing, and saying "2 of 2 written" told people a file was there.
    let written = 0;
    let total = 0;
    let label = '';
    let opened: ExportTarget | null = null;
    // The button goes disabled from the first click, while the Save or folder dialog is still coming up.
    setRunning(CHOOSING);
    setFailed(null);
    try {
      const chosen = output === 'file' ? await chooseExportFile(name, isTauriApp, 'own') : await chooseExportFolder(name, isTauriApp);
      if (!chosen) return;
      opened = chosen;
      if (controller.signal.aborted) return;
      label = chosen.label;
      let staged = 0;
      const target: ExportTarget = {
        // As the folder is named once it is made ("Pitch 2" where "Pitch" was taken).
        get label() {
          return chosen.label;
        },
        write: async (file: string, bytes: Uint8Array) => {
          await chosen.write(file, bytes);
          written += 1;
        },
        // A set that appears whole (5.6a): counted as written only once it has its names.
        ...(chosen.stage && chosen.commit
          ? {
              stage: async (file: string, bytes: Uint8Array) => {
                await chosen.stage?.(file, bytes);
                staged += 1;
              },
              commit: async () => {
                await chosen.commit?.();
                written += staged;
                staged = 0;
              },
              abandon: () => chosen.abandon?.() ?? Promise.resolve(),
            }
          : {}),
      };
      setRunning(t('export.exporting'));
      const { what, warning } = await format.run({
        records,
        projectId: project.projectId,
        title,
        scope,
        ...(deckId ? { deckId } : {}),
        ...(swatches ? { swatches } : {}),
        ...(plan ? { plan } : {}),
        ...(plans ? { paper, planUnderlay, planGrid, planDepartments, planUnit, planBothBars } : {}),
        ...(webPageOn ? { webPage: webPage.choice } : {}),
        pixelRatio: pixelRatio === '2' ? 2 : 1,
        file: project.file,
        target,
        progress: (done, of, doing) => {
          total = of;
          setRunning(doing ?? t('export.exportingCount', { done, of }));
        },
        signal: controller.signal,
        scenePalettes: format.options?.scenePalettes === true && scenePalettes,
      });
      closeExportDialog();
      const said = t('export.done', { what, label: target.label });
      // Something went out short: a warning, so it reads as one and stays until it's dismissed.
      if (warning) showNotice(t('export.doneWarning', { said, warning }));
      else showInfo(said);
    } catch (error) {
      // A set that was being made is taken away again: the files this run made and the folder it made for them.
      await opened?.abandon?.().catch(() => undefined);
      if (controller.signal.aborted) {
        showInfo(
          written === 0 ? t('export.stoppedNothing') : t('export.stoppedPartway', { written, total, label }),
        );
      } else setFailed(failureMessage(error, written, total, label));
    } finally {
      // Done, stopped or failed: a folder export gives its token back (B6), so nothing more is written with it.
      await opened?.end?.().catch(() => undefined);
      if (stopper.current === controller) stopper.current = null;
      busy.current = false;
      setRunning(null);
    }
  };

  return (
    // Wider than the kit's 520 for Export Project's seven formats, in rows of four: every name whole, and still inside
    // the kit's smallest window (1024 wide). A deck's, a plan's and a palette's few keep the kit's width.
    <Modal title={t('exportDialog.export')} onClose={stop} {...(manyFormats ? { width: EXPORT_WIDTH } : {})}>
      {/* The kit's segmented control, square and ink-filled, rather than the webview's round radio dots. */}
      <SegmentedControl
        label={t('exportDialog.format')}
        options={formats.map((f) => ({ value: f.id, label: f.label, hint: f.description }))}
        value={format?.id ?? ''}
        onChange={setFormatId}
        // More than five names don't fit one row of the window: rows of four, every name whole in
        // English and Spanish at about 151 px a cell.
        {...(manyFormats ? { columns: 4 } : {})}
      />
      {format && <p className="-mt-2 text-[12px] text-text-muted">{format.description}</p>}
      {format?.options?.scenePalettes && (
        <Toggle
          label={t('exportDialog.scenePalettes')}
          checked={scenePalettes}
          disabled={running !== null}
          onChange={(on) => {
            setScenePalettes(on);
            saveSettings({ pdfScenePalettes: on });
          }}
        />
      )}
      {format?.options?.pixelRatio && (
        <SegmentedControl
          label={t('export.deck.pixelRatio')}
          options={[
            { value: '1', label: t('export.deck.pixelRatio.1') },
            { value: '2', label: t('export.deck.pixelRatio.2') },
          ]}
          value={pixelRatio}
          disabled={running !== null}
          onChange={setPixelRatio}
        />
      )}
      {plans && (
        <>
          <Select
            label={t('callSheet.paper')}
            value={paperChoice}
            disabled={running !== null}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (isPaperChoice(next)) setPaperChoice(next);
            }}
          >
            <option value="region">{t('callSheet.paper.region', { paper: t(paper === 'letter' ? 'callSheet.paper.letter' : 'callSheet.paper.a4') })}</option>
            <option value="letter">{t('callSheet.paper.letter')}</option>
            <option value="a4">{t('callSheet.paper.a4')}</option>
          </Select>
          <p className="-mt-2 text-[12px] text-text-muted" data-plan-paper-note="">
            {t('export.plan.paperNote')}
          </p>
          <Select
            label={t('export.plan.departments')}
            value={planDepartments}
            disabled={running !== null}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setPlanDepartments(next === 'everything' || next === 'each' ? next : (PRINT_DEPARTMENTS.find((d) => d === next) ?? 'everything'));
            }}
          >
            <option value="everything">{t('export.plan.departments.everything')}</option>
            {PRINT_DEPARTMENTS.map((department) => (
              <option key={department} value={department}>
                {groupName(department)}
              </option>
            ))}
            <option value="each">{t('export.plan.departments.each')}</option>
          </Select>
          <Select
            label={t('export.plan.units')}
            value={planUnit}
            disabled={running !== null}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (next === 'metres' || next === 'feet') setPlanUnit(next);
            }}
          >
            <option value="metres">{t('app.planUnits.metres')}</option>
            <option value="feet">{t('app.planUnits.feet')}</option>
          </Select>
          <Toggle label={t('export.plan.bothBars')} checked={planBothBars} disabled={running !== null} onChange={setPlanBothBars} />
          <Toggle label={t('export.plan.underlay')} checked={planUnderlay} disabled={running !== null} onChange={setPlanUnderlay} />
          <Toggle label={t('export.plan.grid')} checked={planGrid} disabled={running !== null} onChange={setPlanGrid} />
        </>
      )}
      {webPageOn && <WebPageOptions state={webPage} disabled={running !== null} />}
      {!whole && !deckId && !swatches && !plan && !webPageOn && (
      <Select
        label={t('exportDialog.scenes')}
        value={sceneId}
        onChange={(event) => {
          setSceneId(event.currentTarget.value);
        }}
      >
        <option value="">{t('exportDialog.wholeProject')}</option>
        {scenes.map((s) => (
          <option key={s.record.id} value={s.record.id}>
            {t('export.sceneOption', { scene: sceneLabel(s.fields.number), heading: headingOf(s.fields) })}
          </option>
        ))}
      </Select>
      )}
      {noColours ? (
        <p role="alert" className="sb-label inline-block self-start bg-warning px-[7px] py-1 text-paper-fixed">
          {t('export.swatches.none')}
        </p>
      ) : swatches ? (
        <p className="text-[13px]">{tn('count.colors', colours?.hexes.length ?? 0)}</p>
      ) : webPageOn ? (
        // The window's own alert says when there is nothing to show (WebPageOptions); otherwise, the watermark.
        webPageNothing ? null : <p className="text-[13px]">{carries ? t('export.watermark', { text: watermark.text, position: POSITION_LABEL[watermark.position].toLowerCase() }) : t('export.noWatermark')}</p>
      ) : noPlans ? (
        <p role="alert" className="sb-label inline-block self-start bg-warning px-[7px] py-1 text-paper-fixed" data-plan-nothing="">
          {nothing}
        </p>
      ) : plans ? (
        <p className="text-[13px]">
          {planDepartments === 'everything' ? (
            <Trans k={pluralKey('export.plan.count', planCount)} parts={{ count: <span className="font-mono">{String(planCount)}</span> }} />
          ) : planDepartments === 'each' ? (
            <Trans k={pluralKey('export.plan.countEach', planCount)} parts={{ count: <span className="font-mono">{String(planCount)}</span> }} />
          ) : (
            <Trans k={pluralKey('export.plan.countDepartment', planCount)} parts={{ count: <span className="font-mono">{String(planCount)}</span>, department: groupName(planDepartments) }} />
          )}{' '}
          {carries ? t('export.watermark', { text: watermark.text, position: POSITION_LABEL[watermark.position].toLowerCase() }) : t('export.noWatermark')}
        </p>
      ) : noPages ? (
        <p role="alert" className="sb-label inline-block self-start bg-warning px-[7px] py-1 text-paper-fixed">
          {t('export.deck.noPages')}
        </p>
      ) : whole ? (
        <p className="text-[13px]">{format.wholeNote ?? t('export.wholeProject')}</p>
      ) : deckId ? (
        <p className="text-[13px]">
          <Trans k={pluralKey('export.deck.pagesNoWorking', pageCount)} parts={{ count: <span className="font-mono">{String(pageCount)}</span> }} />{' '}
          {carries ? t('export.watermark', { text: watermark.text, position: POSITION_LABEL[watermark.position].toLowerCase() }) : t('export.noWatermark')}
        </p>
      ) : (
        <p className="text-[13px]">
          <Trans k={pluralKey('export.framesNoTrash', frames)} parts={{ count: <span className="font-mono">{String(frames)}</span> }} />{' '}
          {carries ? t('export.watermark', { text: watermark.text, position: POSITION_LABEL[watermark.position].toLowerCase() }) : t('export.noWatermark')}
        </p>
      )}
      {failed !== null && (
        <p role="alert" className="sb-label inline-block self-start bg-warning px-[7px] py-1 text-paper-fixed">
          {failed}
        </p>
      )}
      {running !== null && (
        <p role="status" className="font-mono text-[12px]">
          {running === CHOOSING ? t('export.choosing') : running}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={stop}>{running === null || running === CHOOSING ? t('common.cancel') : t('export.stop')}</Button>
        <Button variant="primary" disabled={running !== null || noPages || noColours || noPlans || webPageNothing || (frames === 0 && !whole && !deckId && !swatches && !plans && !webPageOn)} onClick={() => void run()}>
          {output === 'folder' ? t('export.chooseFolder') : t('export.save')}
        </Button>
      </div>
    </Modal>
  );
}
