import tokens from '../../../../design/tokens/tokens.json';
import { PAPER, type Surfaces } from '../../../ui/theme/generator/families';
import { readProjectTheme } from '../../../ui/theme/projectTheme';
import type { JsonValue } from '../../../core/model/record';
import { ASPECT_RATIOS, type AspectRatio } from '../../../core/model/storyboard';
import { base64 } from './base64';

// The web page's one style sheet (Export as a web page): the kit's feel on paper (design/DESIGN.md: paper ground, ink type,
// boxed sections with 1.5px rules, uppercase mono labels, bold headings, no radius, no shadow, no accent), the project's
// own colours where it has a theme, else the kit's, light and dark; one column to 960px, nothing scrolling sideways at
// 320px; printed always in the light colours. The page's policy allows this sheet alone, by its hash, so nothing else
// can style it, and no element carries a `style` attribute.

/** The class names the page uses; markup.ts takes no other. */
export const CLASS = {
  top: 'top',
  logo: 'logo',
  company: 'company',
  exported: 'exported',
  contents: 'contents',
  section: 'section',
  sheet: 'sheet',
  box: 'box',
  row: 'row',
  label: 'label',
  mono: 'mono',
  big: 'big',
  muted: 'muted',
  golden: 'golden',
  changed: 'changed',
  stamp: 'stamp',
  map: 'map',
  pin: 'pin',
  credit: 'credit',
  person: 'person',
  times: 'times',
  scene: 'scene',
  safety: 'safety',
  emergency: 'emergency',
  notes: 'notes',
  day: 'day',
  totals: 'totals',
  address: 'address',
  licence: 'licence',
  frame: 'frame',
  // The storyboard: a scene's block, its frames' grid, a frame's picture or its empty box, the AI mark, the status.
  board: 'board',
  frames: 'frames',
  shot: 'shot',
  blank: 'blank',
  ai: 'ai',
  status: 'status',
  // The plans: a view, a page's picture, its legend's words.
  plan: 'plan',
  planPage: 'plan-page',
  legend: 'legend',
} as const;

/** A frame's box class for the project's frame shape, by its known id ("2.39:1" is `aspect-2-39-1`). */
export const aspectClass = (id: AspectRatio): string => `aspect-${id.replace(/[.:]/g, '-')}`;

/** An aspect ratio's id as two whole numbers, width and height ("2.39:1" is 239 by 100). */
export function aspectNumbers(id: AspectRatio): [number, number] {
  const [width = '1', height = '1'] = id.split(':');
  const places = Math.max(width.split('.')[1]?.length ?? 0, height.split('.')[1]?.length ?? 0);
  const scale = 10 ** places;
  return [Math.round(Number(width) * scale), Math.round(Number(height) * scale)];
}

export const CLASS_NAMES: ReadonlySet<string> = new Set([...Object.values(CLASS), ...ASPECT_RATIOS.map((a) => aspectClass(a.id))]);

/** The colours a mode needs, by CSS name. */
interface ModeColours {
  bg: string;
  surface: string;
  rule: string;
  text: string;
  muted: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

/** One token: the project's when it is `#` and six hex digits, else the kit's. */
const token = (own: unknown, kit: string): string => (typeof own === 'string' && HEX.test(own) ? own.toUpperCase() : kit);

function coloursOf(own: Partial<Surfaces> | null, kit: Surfaces): ModeColours {
  return {
    bg: token(own?.bg, kit.bg),
    surface: token(own?.surface, kit.surface),
    rule: token(own?.border, kit.border),
    text: token(own?.text, kit.text),
    muted: token(own?.textMuted, kit.textMuted),
  };
}

/** The page's colours, light and dark: the project's theme's tokens when it has them, else the kit's (the Paper family). */
export function pageColours(theme: JsonValue | undefined): { light: ModeColours; dark: ModeColours } {
  const own = readProjectTheme(theme)?.tokens ?? null;
  return { light: coloursOf(own?.light ?? null, PAPER.light), dark: coloursOf(own?.dark ?? null, PAPER.dark) };
}

const variables = (c: ModeColours): string => `--bg:${c.bg};--surface:${c.surface};--rule:${c.rule};--text:${c.text};--muted:${c.muted}`;

/** The fixed tokens that never follow a theme: golden hour's Burning Flame, Truffle for warnings, the kit's ink. */
const FIXED = `--highlight:${token(tokens.color.highlight, '#FFB162')};--warning:${token(tokens.color.warning, '#A35139')};--ink:${token(tokens.color.light.ink, '#16150F')}`;

export interface StyleFonts {
  /** Inter Tight's variable file (src/ui/fonts/intertight/InterTight[wght].ttf). */
  sans: Uint8Array;
  /** JetBrains Mono's variable file (src/ui/fonts/jetbrainsmono/JetBrainsMono[wght].ttf). */
  mono: Uint8Array;
}

const face = (family: string, bytes: Uint8Array, weights: string): string =>
  `@font-face{font-family:"${family}";src:url(data:font/ttf;base64,${base64(bytes)}) format("truetype");font-weight:${weights};font-style:normal;font-display:block}`;

const SANS = '"Inter Tight",system-ui,sans-serif';
const MONO = '"JetBrains Mono",ui-monospace,monospace';

/** The rules that never change. */
const RULES = [
  '*,*::before,*::after{box-sizing:border-box}',
  'html{-webkit-text-size-adjust:100%;text-size-adjust:100%}',
  `body{margin:0 auto;max-width:960px;padding:16px;background:var(--bg);color:var(--text);font:400 15px/1.5 ${SANS};overflow-wrap:anywhere;word-break:normal}`,
  'h1,h2,h3,h4,p,ul,ol,dl,dd,figure,pre{margin:0}',
  'ul,ol{padding:0;list-style:none}',
  'h1{font-size:28px;font-weight:800;line-height:1.15;letter-spacing:-0.02em}',
  'h2{font-size:20px;font-weight:700;letter-spacing:-0.01em;padding:6px 0;border-bottom:1.5px solid var(--rule);margin-bottom:8px}',
  'h3{font-size:17px;font-weight:700}',
  'h4{font-size:15px;font-weight:700}',
  'a{color:inherit;text-decoration:underline;text-underline-offset:2px}',
  'a:focus-visible{outline:2px solid var(--text);outline-offset:2px}',
  `.label{font:500 11px/1.4 ${MONO};text-transform:uppercase;letter-spacing:0.08em;color:var(--muted)}`,
  `.mono{font-family:${MONO};font-variant-numeric:tabular-nums}`,
  '.muted{color:var(--muted)}',
  `.big{font:700 32px/1.1 ${MONO}}`,
  '.top{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:flex-start;padding-bottom:12px;border-bottom:1.5px solid var(--rule);margin-bottom:12px}',
  '.top div{flex:1 1 240px;min-width:0}',
  '.logo{display:block;max-width:140px;max-height:40px;width:auto;height:auto}',
  `.company{font:600 12px/1.4 ${MONO};text-transform:uppercase;letter-spacing:0.08em}`,
  '.exported{margin-top:4px}',
  // The contents, a sheet and a day are filled with the app's panel colour: on the dark ground their rules hardly show
  // without it.
  '.contents{border:1.5px solid var(--rule);padding:8px 12px;margin-bottom:16px;background:var(--surface)}',
  '.contents li{margin:2px 0}',
  '.contents ul ul{padding-left:16px}',
  '.section{margin:24px 0}',
  '.sheet,.day{border:1.5px solid var(--rule);padding:12px;margin:12px 0;background:var(--surface)}',
  // A sheet's sections (LOCATIONS, CAST, CREW…) clear the line above them.
  '.sheet section{margin-top:16px}',
  // "Day 1 of 2" on its own line above a sheet's date; a space after it in a day's heading.
  '.sheet h3 .mono{display:block}',
  '.day h3 .mono{margin-right:6px}',
  '.box{border:1.5px solid var(--rule);padding:8px 10px;margin:8px 0}',
  '.row{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:baseline}',
  '.row *{min-width:0}',
  '.times{display:flex;flex-wrap:wrap;gap:4px 24px}',
  '.stamp{font-weight:700}',
  '.golden{background:var(--highlight);color:var(--ink);padding:0 4px}',
  '.changed{color:var(--warning)}',
  '.map{position:relative;display:inline-block;max-width:100%;border:1.5px solid var(--rule);margin:8px 0 0}',
  '.map img{display:block;max-width:100%;height:auto}',
  '.pin{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border:1.5px solid var(--ink);background:#FFFFFF}',
  '.pin::after{content:"";position:absolute;left:3.5px;top:3.5px;width:4px;height:4px;background:var(--ink)}',
  '.credit{font-size:11px;color:var(--muted)}',
  '.person,.scene{padding:6px 0;border-bottom:1.5px solid var(--rule)}',
  // The last one's rule would double its box's.
  '.person:last-child,.scene:last-child{border-bottom:0}',
  '.safety{border:1.5px solid var(--rule);padding:8px 10px;margin:8px 0}',
  `.emergency{font:700 24px/1.2 ${MONO}}`,
  '.notes{white-space:normal}',
  '.totals{display:flex;flex-wrap:wrap;gap:4px 16px}',
  '.address{overflow-wrap:anywhere}',
  `.licence pre{white-space:pre-wrap;font:400 12px/1.5 ${MONO};margin-top:8px}`,
  '.frame{break-inside:avoid;min-width:0}',
  // The storyboard: three frames to a row from 900px, two from 560px, one below; each picture in a 1.5px rule.
  '.board{margin:16px 0}',
  '.board h3{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;padding:6px 0;border-bottom:1.5px solid var(--rule);margin-bottom:8px}',
  '.frames{display:grid;grid-template-columns:minmax(0,1fr);gap:16px 12px}',
  '@media (min-width:560px){.frames{grid-template-columns:repeat(2,minmax(0,1fr))}}',
  '@media (min-width:900px){.frames{grid-template-columns:repeat(3,minmax(0,1fr))}}',
  '.frame figcaption{margin-top:6px;font-size:13px}',
  '.frame figcaption p{margin:2px 0}',
  '.shot,.blank{display:block;width:100%;border:1.5px solid var(--rule)}',
  '.shot{height:auto}',
  `.blank{display:flex;align-items:center;justify-content:center;padding:8px;text-align:center;font:600 11px/1.4 ${MONO};text-transform:uppercase;letter-spacing:0.08em}`,
  ...ASPECT_RATIOS.map((a) => {
    const [width, height] = aspectNumbers(a.id);
    return `.${aspectClass(a.id)}{aspect-ratio:${String(width)}/${String(height)}}`;
  }),
  `.ai{font:700 10px/1.2 ${MONO};border:1px solid currentColor;padding:0 3px}`,
  `.status{font-family:${MONO}}`,
  // The plans: each page's picture at the page's full width, its legend's words under it.
  '.plan{margin:16px 0}',
  '.plan-page{display:block;width:100%;height:auto;border:1.5px solid var(--rule);margin:8px 0}',
  '.legend h4{margin-top:8px}',
  '.legend ul{margin:2px 0}',
  'footer{border-top:1.5px solid var(--rule);margin-top:24px;padding-top:8px;font-size:13px}',
  'footer p{margin:4px 0}',
  'img{max-width:100%;height:auto}',
  'table{border-collapse:collapse;width:100%}',
  'th,td{text-align:left;vertical-align:top;padding:4px 8px 4px 0;border-bottom:1.5px solid var(--rule)}',
];

/** The page's one style sheet: the fonts, the colours light and dark, the rules and the print rules. */
export function styleSheet(theme: JsonValue | undefined, fonts: StyleFonts): string {
  const colours = pageColours(theme);
  return [
    face('Inter Tight', fonts.sans, '100 900'),
    // JetBrains Mono's variable file holds 100 to 800.
    face('JetBrains Mono', fonts.mono, '100 800'),
    `:root{color-scheme:light dark;${variables(colours.light)};${FIXED}}`,
    ...RULES,
    // The dark colours after the constant rules, so its own rules win there: "Changed since issued" in the plain text
    // colour (Truffle on the dark ground fails AA).
    `@media (prefers-color-scheme:dark){:root{${variables(colours.dark)}}.changed{color:var(--text)}}`,
    // On paper: the light colours whatever the reader's scheme; every section but the first on a new page, and every
    // call sheet and plan but the first of its section (`~`: the sheet may hold no `>`); a heading on the page of what
    // follows it, never alone at a page's foot; 2px each side, so the right-hand rules aren't cut at the page's edge;
    // nothing split that reads as one; three frames to a row; a web link's address readable where its words aren't it.
    `@media print{:root{color-scheme:light;${variables(colours.light)}}.changed{color:var(--warning)}body{max-width:none;padding:0 2px}` +
      '.section ~ .section,.sheet ~ .sheet,.plan ~ .plan{break-before:page}h2,h3,h4{break-after:avoid}.box,.person,.scene,.safety,.frame,.day,.plan-page{break-inside:avoid}' +
      '.contents{display:none}.frames{grid-template-columns:repeat(3,minmax(0,1fr))}.plan details{display:none}' +
      'a[href^="http"]:not(.address)::after{content:" (" attr(href) ")";font-size:11px}}',
    '@page{margin:12mm}',
  ].join('\n');
}

/** SHA-256 of the style element's text, base64: what the policy names. */
export async function styleHash(style: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(style));
  return base64(new Uint8Array(digest));
}

/** The page's policy: no script, no request, pictures and fonts from `data:` alone, this style sheet alone. */
export function pagePolicy(styleHashBase64: string): string {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(styleHashBase64)) throw new Error('The style hash is not a SHA-256 in base64.');
  return `default-src 'none'; img-src data:; font-src data:; style-src 'sha256-${styleHashBase64}'; base-uri 'none'; form-action 'none'`;
}
