import type { PlanUnit } from '../../core/model/length';
import type { Paper } from '../../core/model/paper';
import type { SbdRecord } from '../../core/model/record';
import type { ExportTarget } from '../../core/storage/exportFiles';
import type { ProjectFile } from '../../core/storage/driver';
import { deckPdf } from './deckPdf';
import { deckPng } from './deckPng';
import { pdfStoryboard } from './pdfStoryboardFormat';
import { planDayPdf, planScenePdf, planSetupPdf, planSetupPng, type PlanTarget } from './planExport';
import type { LeftOut, PlanDepartments, PlanView } from './planPages';
import { pngFrames } from './pngFrames';
import type { SwatchSource } from './swatchSet';
import { swatchesAse } from './swatchesAse';
import { swatchesPng } from './swatchesPng';
import type { ExportScope } from './scope';
import type { WatermarkUse } from './watermark';
import { fullArchiveFormat, projectJsonFormat } from './projectJsonFormat';
import { shotListCsvFormat } from './shotListCsv';
import { departmentCopyFormat, type DepartmentCopyRun } from './departmentCopyFormat';
import { webPageFormat } from './webPageFormat';
import type { WebPageChoice } from '../../core/model/webPage';

// The export registry (1.24, docs/PLAN.md D): a format is one file plus one line below. Each says what it makes, for
// which scopes, and whether it writes one file or a folder of them; its `run` reads the records in scope (never the
// Trash) and writes through the target src/core/storage gives it.

export interface ExportContext {
  records: Readonly<Record<string, SbdRecord>>;
  projectId: string;
  /** The project's title, for names. */
  title: string;
  scope: ExportScope;
  file: ProjectFile;
  target: ExportTarget;
  /** Called as work goes, for a progress line: done so far, of all, or what it's doing instead when it says. */
  progress: (done: number, total: number, doing?: string) => void;
  /** Aborted when the person stops the export: a format checks it between files and stops there. */
  signal: AbortSignal;
  /** Print each scene's palette in its heading (polish PP); formats without headings ignore it. */
  scenePalettes?: boolean;
  /** The deck an export from a deck's Export button is for (5.6a); absent for Export Project. */
  deckId?: string;
  /** The colours an export from a palette or a brand kit is for (5.6b); absent for the other exports. */
  swatches?: SwatchSource;
  /** A page's pixels per world unit, 1 or 2, for the formats that offer the choice. */
  pixelRatio?: 1 | 2;
  /** The setup, scene or shoot day a plan export from the Plan tile or Shoot days is for (6.10); absent for Export Project. */
  plan?: PlanTarget;
  /** The paper a plan prints on (6.10): the call sheet's choice, by region unless set. */
  paper?: Paper;
  /** Whether a plan prints its room's underlay, dimmed, and its light grid (6.10's export choices, both on by default). */
  planUnderlay?: boolean;
  planGrid?: boolean;
  /** What a plan prints (6.17): everything (as before, when absent), one department's print, or each department's. */
  planDepartments?: PlanDepartments;
  /** Units on paper (Kevin, Nov 18): the plan's lengths, scale and grid; this computer's plan units when absent. */
  planUnit?: PlanUnit;
  /** The printed scale bar in metres and in feet, one above the other, whatever the units on paper. */
  planBothBars?: boolean;
  /** A department's copy (D.1): the departments and switches picked, and the new file the Save dialog named. */
  departmentCopy?: DepartmentCopyRun;
  /** The web page's sections, day and switches, as the Export window has them (brief C). */
  webPage?: WebPageChoice;
}

export interface ExportFormatOptions {
  /** The format can print scene palettes, so Export offers the choice. */
  scenePalettes?: boolean;
  /** The format draws pages at 1x or 2x, so Export offers the choice. */
  pixelRatio?: boolean;
  /** The format prints plans (6.10), so Export offers the paper, the underlay and the grid. */
  plan?: boolean;
  /** The format is the web page, so Export offers its sections, its day and its switches instead of the scenes. */
  webPage?: boolean;
}

export interface ExportFormat {
  id: string;
  label: string;
  /** What it writes, in a sentence. */
  description: string;
  /** `project`: a new project file (D.1's department copy), named by the new-project Save dialog and written through the driver. */
  output: 'file' | 'folder' | 'project';
  /** Where a plan format's run writes for a Departments choice, when that differs from `output` (6.17: a PNG of each department is a folder of them). */
  outputFor?: (departments: PlanDepartments) => 'file' | 'folder';
  /** It is for the open deck (5.6a), offered from the deck's Export button and not in Export Project. */
  deck?: true;
  /** It is for a scene's palette or the brand kit (5.6b), offered from them and not in Export Project. */
  swatches?: true;
  /** It is for the Plan tile's setup (`view`) or a shoot day (`day`), offered from them (6.10) and not in Export Project. */
  plans?: 'view' | 'day';
  /** The watermark it carries, when Watermark Settings say so; none for a report. */
  watermark?: WatermarkUse;
  /** The choices Export offers for it. */
  options?: ExportFormatOptions;
  /**
   * It's the project itself, not a view of it (Project data as JSON, 2.9): always all of it, History and Trash
   * included, so Export offers no choice of scenes.
   */
  wholeProject?: true;
  /** What a whole-project file holds, said under the choice (3.14: Project data and Full archive hold different things). */
  readonly wholeNote?: string;
  /** The file's name, or the new folder's, for this scope. */
  name: (title: string, sceneNumber: string | null, departments?: PlanDepartments) => string;
  /** The file's name for a plan export's target (6.10: "Bey County SC004 Setup 2 plan.pdf"). */
  planName?: (title: string, records: Readonly<Record<string, SbdRecord>>, target: PlanTarget, departments?: PlanDepartments) => string;
  /**
   * The plans a plan format prints, in order, for its target (or, from Export Project, its scope): one function, so what
   * the dialog counts is what is printed (6.10 review). None says there is nothing to print.
   */
  planViews?: (records: Readonly<Record<string, SbdRecord>>, projectId: string, target: PlanTarget | undefined, scope: ExportScope, departments?: PlanDepartments) => readonly PlanView[];
  /** How many of its possible pages a plan format leaves out, with nothing drawn and no frames (6.10 review): its result says so. */
  planLeftOut?: (records: Readonly<Record<string, SbdRecord>>, projectId: string, target: PlanTarget | undefined, scope: ExportScope) => LeftOut;
  /** Resolves to what it wrote. */
  run: (context: ExportContext) => Promise<ExportResult>;
}

export interface ExportResult {
  /** In words: "12 frames". */
  what: string;
  /** What went out short, for the person to see: frames whose picture the file no longer holds. */
  warning?: string;
  /** A sentence said after it (D.6b's additions: an update's waiting changes, how many went and how many couldn't). */
  note?: string;
}

export const FORMATS: readonly ExportFormat[] = [pdfStoryboard, shotListCsvFormat, pngFrames, planScenePdf, webPageFormat, projectJsonFormat, fullArchiveFormat];

/** What the Plan tile's Export menu offers (6.10): the shown setup's plan as a PDF or a PNG, and its scene's plans. */
export const PLAN_FORMATS: readonly ExportFormat[] = [planSetupPdf, planSetupPng, planScenePdf];

/** What a day's Plans (PDF) in Shoot days offers (6.10): the day's plans. */
export const DAY_PLAN_FORMATS: readonly ExportFormat[] = [planDayPdf];

/** What a deck's Export button offers (5.6a): scoped to the open deck, so none is in Export Project's list above. */
export const DECK_FORMATS: readonly ExportFormat[] = [deckPdf, deckPng];

/** What a palette's or a brand kit's Export swatches offers (5.6b): scoped to the colours, so none is in Export Project's list. */
export const SWATCH_FORMATS: readonly ExportFormat[] = [swatchesPng, swatchesAse];

/** What the project menu's Department copy… offers (D.1): a new project file for the departments picked, not in Export Project's list. */
export const COPY_FORMATS: readonly ExportFormat[] = [departmentCopyFormat];
