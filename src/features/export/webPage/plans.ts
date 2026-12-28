import { t } from '../../../core/i18n';
import type { LegendEntry, PlanHeader } from '../planPages';
import { el, join, picture, type Child, type EncodedPicture, type Markup, type PictureType } from './markup';
import { CLASS } from './style';

// The plans on the web page (Export as a web page): each plan the plan PDF prints, its header's words as a heading, each
// of its pages as a picture at the page's full width, and under them, closed, its legend's and its frames' words as
// text, so a plan can be read, searched and read aloud on a phone. Printed, each plan on its own page and the words left
// out (the picture has the legend). The pictures come in painted (pictures.ts); this is pure.

/** One painted page of a plan. */
export interface PlanPagePicture {
  bytes: Uint8Array | EncodedPicture;
  type: PictureType;
  width: number;
  height: number;
}

/** One plan as the page shows it. */
export interface PlanViewPicture {
  header: Pick<PlanHeader, 'slate' | 'setup' | 'days'>;
  pages: readonly PlanPagePicture[];
  legend: readonly LegendEntry[];
  frames: readonly LegendEntry[];
}

const entryText = (entry: LegendEntry): string => entry.parts.map((part) => part.text).join('');

/** Legend entries as the page writes them: headings as headings, the lines under each as a list. */
function entriesMarkup(entries: readonly LegendEntry[]): Markup {
  const out: Child[] = [];
  let items: Markup[] = [];
  const close = () => {
    if (items.length > 0) out.push(el('ul', {}, ...items));
    items = [];
  };
  for (const entry of entries) {
    const words = entryText(entry);
    if (entry.kind === 'heading') {
      close();
      out.push(el('h4', { class: CLASS.label }, words));
    } else if (entry.kind === 'subheading') {
      close();
      out.push(el('p', {}, el('strong', {}, words)));
    } else items.push(el('li', {}, words));
  }
  close();
  return join(...out);
}

function viewMarkup(view: PlanViewPicture): Markup {
  const { slate, setup, days } = view.header;
  const alt = [slate, setup, days].filter((words): words is string => words !== null && words !== '').join(' · ');
  return el(
    'article',
    { class: CLASS.plan },
    el('h3', {}, slate),
    setup ? el('p', { class: CLASS.mono }, setup) : null,
    days ? el('p', { class: CLASS.muted }, days) : null,
    ...view.pages.map((page) => picture(page.bytes, page.type, { alt, width: page.width, height: page.height, class: CLASS.planPage })),
    el('details', { class: CLASS.legend }, el('summary', {}, t('legend.title')), entriesMarkup(view.legend), entriesMarkup(view.frames)),
  );
}

/** The plans section: each plan in order. Null when there is none. */
export function plansSection(views: readonly PlanViewPicture[]): Markup | null {
  return views.length === 0 ? null : join(...views.map(viewMarkup));
}
