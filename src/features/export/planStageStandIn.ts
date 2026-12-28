import { Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { DIM_OPACITY } from '../../ui/canvas/ItemNodes';
import type { CanvasItem } from '../../ui/canvas/types';
import type { Matrix, PrintNode } from './deckDisplay';
import type { PlanArea } from './planPages';
import { printZoom, PRINT_COLOURS } from './planRender';

// A stand-in for PageStage: the plan's React elements as Konva would make them, as PrintNodes, so a test in Node can read
// what a plan page draws (planPrint.test.ts, and the web page's tests). Tests only: nothing in the app imports it. An
// element's React props are `given` here, so the assistant table's scan of what the app reads (assistantView.test.ts)
// never reads them as a record's.

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
export const mul = (first: Matrix, second: Matrix): Matrix => {
  const [a1, b1, c1, d1, e1, f1] = first;
  const [a2, b2, c2, d2, e2, f2] = second;
  return [a1 * a2 + b1 * c2, a1 * b2 + b1 * d2, c1 * a2 + d1 * c2, c1 * b2 + d1 * d2, e1 * a2 + f1 * c2 + e2, e1 * b2 + f1 * d2 + f2];
};

/** Konva's transform for a node's attributes: its offset, scale, rotation, then its place. */
export function konvaMatrix(a: Record<string, unknown>): Matrix {
  const n = (k: string, d: number) => {
    const v = a[k];
    return typeof v === 'number' ? v : d;
  };
  const r = (n('rotation', 0) * Math.PI) / 180;
  let m: Matrix = [1, 0, 0, 1, -n('offsetX', 0), -n('offsetY', 0)];
  m = mul(m, [n('scaleX', 1), 0, 0, n('scaleY', 1), 0, 0]);
  m = mul(m, [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]);
  return mul(m, [1, 0, 0, 1, n('x', 0), n('y', 0)]);
}

export const KINDS: Readonly<Record<string, PrintNode['kind']>> = { Group: 'group', Rect: 'rect', Line: 'line', Path: 'path', Text: 'text', Circle: 'ellipse', Wedge: 'wedge', Shape: 'glyph', Image: 'image' };

export function nodesOf(element: ReactNode): PrintNode[] {
  if (Array.isArray(element)) return element.flatMap((e: ReactNode) => nodesOf(e));
  if (!isValidElement(element)) return [];
  const el = element as ReactElement<Record<string, unknown>>;
  const given = el.props;
  if (el.type === Fragment) return nodesOf(given.children as ReactNode);
  if (typeof el.type === 'function') {
    const fn = el.type as ((p: unknown) => ReactNode) & { name: string };
    // The two drawings with hooks: an icon's text (its Shape carries the part) and a picture (its image carries its hash).
    const part = given.part as { kind?: string } | undefined;
    if (part?.kind === 'text') return [{ kind: 'glyph', matrix: IDENTITY, opacity: 1, visible: true, attrs: { sbText: part }, children: [] }];
    if (fn.name === 'PictureNode') return [{ kind: 'image', matrix: IDENTITY, opacity: 1, visible: true, attrs: { sbSha: given.sha256 ?? '', width: given.width, height: given.height }, children: [] }];
    return nodesOf(fn(given));
  }
  const kind = typeof el.type === 'string' ? KINDS[el.type] : undefined;
  if (!kind) return [];
  const attrs: Record<string, unknown> = { ...given };
  const node: PrintNode = {
    kind,
    matrix: konvaMatrix(attrs),
    opacity: typeof attrs.opacity === 'number' ? attrs.opacity : 1,
    visible: attrs.visible !== false,
    attrs,
    children: kind === 'group' ? nodesOf(given.children as ReactNode) : [],
  };
  if (kind === 'text') {
    const size = typeof attrs.fontSize === 'number' ? attrs.fontSize : 12;
    return [{ ...node, layout: { lines: [{ text: typeof attrs.text === 'string' ? attrs.text : '' }], width: typeof attrs.width === 'number' ? attrs.width : 0, height: size, baselineShift: size * 0.35 } }];
  }
  return [node];
}

/** The plan area as PageStage draws it in print mode: page fitted to the box, each item's drawing past its box under it, a dimmed one dimmed. */
export function stageOf(area: PlanArea): PrintNode {
  const s = Math.min(area.box.width / area.world.width, area.box.height / area.world.height);
  const context = { colours: PRINT_COLOURS, zoom: printZoom(area.pointsPerUnit), inView: true, present: true, print: true };
  const itemNode = (item: CanvasItem): PrintNode => {
    const place = konvaMatrix({ x: item.x + item.width / 2, y: item.y + item.height / 2, offsetX: item.width / 2, offsetY: item.height / 2, rotation: item.rotation });
    const children: PrintNode[] = [];
    if (item.beyond) children.push({ kind: 'group', matrix: place, opacity: 1, visible: true, attrs: {}, children: nodesOf(item.beyond.draw({ width: item.width, height: item.height, rotation: item.rotation, ...context })) });
    children.push({ kind: 'group', matrix: place, opacity: 1, visible: true, attrs: {}, children: nodesOf(item.draw?.({ width: item.width, height: item.height, ...context })) });
    return { kind: 'group', matrix: IDENTITY, opacity: item.dim ? DIM_OPACITY : 1, visible: true, attrs: {}, children };
  };
  const offX = (area.box.width - area.world.width * s) / 2 - area.world.x * s;
  const offY = (area.box.height - area.world.height * s) / 2 - area.world.y * s;
  return { kind: 'group', matrix: [s, 0, 0, s, offX, offY], opacity: 1, visible: true, attrs: {}, children: area.items.map(itemNode) };
}
