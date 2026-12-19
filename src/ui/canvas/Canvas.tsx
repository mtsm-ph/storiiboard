import type Konva from 'konva';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Circle, Layer, Line, Rect, Shape, Stage, Transformer } from 'react-konva';
import { t, tn } from '../../core/i18n';
import type { PlanUnit } from '../../core/model/length';
import type { CanvasViewChoice } from '../../core/storage/settings';
import { cx } from '../cx';
import { CanvasMenu } from './CanvasMenu';
import { boundsFor, boundsOf, fitViewOf, rectFromCorners, topmostAt, turnsByHandle } from './hitTest';
import { arrangeForKey, commandForKey, hostToolForKey, isCommand, paneKey, quickSideFor, toolForKey, zoomShortcut, zoomStepFor, type KeyLike } from './keys';
import { drawnItems, mountedItems } from './culling';
import { beyondKey, ItemNodes, UPRIGHT, type RegisterNode } from './ItemNodes';
import { fitScreenSized, holdScreenSized, releaseScreenSized } from './screenSized';
import { createZoomSettle } from './zoomSettle';
import { anchorOf, resolveLinks, type RouteEntry } from './resolveLinks';
import { LinkShape, type ResolvedLink } from './LinkShapes';
import { Minimap } from './Minimap';
import { ScaleUnits } from './ScaleUnits';
import { PASTE_WAIT, pasteEventSeen, pasteStep, waitFoundNoEvent } from './pasteFallback';
import { remadeFor, shownWith } from './liveShown';
import { handledSize, MIN_SIZE, normalisedRotation, nudgeFor, placedAt, shrunkBelow, tidy } from './placement';
import { drawOrder, sectionContents, tabRect, topmostSectionAt } from './sections';
import { mergeGuides, runSnapEnds, snapMove, snapPoint, snapTargetItems, type Guide } from './snapping';
import { dotBox, dotCornerKeepingRatio, dotHandle, dotMove, dotSnapSpacing, dotSpacing, dotSpacingLabel, dotsInView, handleAxes } from './dotGrid';
import { cropDrag, HANDLE_ANCHORS, sideKeepingRatio, soleCropItem, withCropLive, type CropLive, type CropRect } from './cropping';

/** The box Konva's handles hand their bound function, in the stage's pixels. */
interface TransformBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}
import { pathBounds, pathHits, pathMiddle, pathTouchesRect, PICK_DISTANCE, routeBetween, sideMidpoint, sideNormal, SIDES, snapEnd } from './routing';
import { itemAt, marqueePicks, menuPickAt, pickable, pickOrder } from './picking';
import { DOUBLE_PRESS_MS, END_SNAP, nextPoint, NO_MODS, pathAngle, runClick, runKey, runPoints, runStart, toolEndsRun, type PathDraft, type PathMods } from './pathRun';
import { Rulers, RULER_SIZE } from './Rulers';
import { gridLines, gridPull, pointAlong, scaleBarLength, snapMoveByPoints, snapToGrid, type GridSnap } from './scale';
import {
  isAttached,
  isHostTool,
  isPlaceTool,
  type CanvasColours,
  type CanvasCommand,
  type CanvasItem,
  type CanvasLink,
  type CanvasScale,
  type ConnectDrop,
  type Geometry,
  type GeometryChange,
  type HostToolId,
  type LinkEnd,
  type LiveBy,
  type MenuAction,
  type PlaceTool,
  type Point,
  type Rect as WorldRect,
  type Side,
  type Size,
  type Tool,
  type ToolSpec,
  type Viewport,
  type ZoomLimits,
} from './types';
import { useCanvasColours } from './useCanvasColours';
import { BOARD_ZOOM, centreOn, middleBeside, panBy, rectsMeet, toScreen, toWorld, unionBounds, visibleWorld, zoomAround } from './viewport';
import { WHEEL_NOTCH_STEP, wheelAction } from './wheel';

// The canvas core (decision 11): a react-konva stage that pans, zooms, selects, moves, resizes and rotates rectangles in
// world units and reports each finished gesture, never a half-done one. It knows nothing of boards: the host gives it
// items (back to front), the selection, the tool and the view, and turns what comes back into edits.
//
// Gestures are worked out here from pointer events and the pure modules beside this file (viewport, hitTest, placement),
// not from Konva's own dragging, so several items move as one and a click is never a one-unit drag. Konva draws, and its
// Transformer does the handles. Only the items whose bounds meet the view are drawn (5.7 does the rest of the performance
// work).

const ARROW_PAN = 48;
const ARROW_PAN_LONG = 192;
/** The + and − buttons' step, and a mouse-mode wheel notch's (6.5.3): one number, so the two agree. */
const ZOOM_STEP = WHEEL_NOTCH_STEP;
const MENU_WIDTH = 212;
/**
 * The pressed one of Paper and Dark, and the Trackpad switch on: an ink fill, and in forced colours (where the fill is
 * gone) the tool strip's outline as its cue (6.5.3 round 3).
 */
const PRESSED_IN_BOX = 'bg-text font-bold text-text-inverse focus-visible:outline-text-inverse forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-3';
/** How long the zoom holds still before the items are drawn for it (pictures change size with it). */
const ZOOM_SETTLE = 150;
/** A zoom that follows a wheel or pinch this soon is theirs: it settles; any other zoom is a jump. */
const WHEEL_WINDOW = 250;
const DRAG_THRESHOLD = 3;
/** How long the items hold still before the tests' `data-handles` is written (6.26), ms: longer than a key's repeat. */
const HANDLES_REPORT_AFTER = 100;
/** A crop leaves at least this many screen pixels a side (6.5.7b), and never less than the host's least size. */
const CROP_MIN_PIXELS = 8;
const BUTTON = 'sb-label flex h-7 items-center justify-center px-2.5 focus-visible:-outline-offset-4';
const ZOOM_BUTTON = cx(BUTTON, 'text-text hover:bg-surface-raised');
const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const ALL_ANCHORS = ['top-left', 'top-center', 'top-right', 'middle-right', 'bottom-right', 'bottom-center', 'bottom-left', 'middle-left'];
/** All but the middles of the long sides (top and bottom in the item's own box): an item resized by its ends (endsOnly). */
const END_ANCHORS = ['top-left', 'top-right', 'middle-right', 'bottom-right', 'bottom-left', 'middle-left'];
const ROTATION_SNAPS = Array.from({ length: 24 }, (_, i) => i * 15);
/** The "+" handles of a quick connected copy (5.2) sit this far outside a side, in screen pixels; the rotate handle is further. */
const QUICK_OFFSET = 13;
const QUICK_SIZE = 12;
/** How near (screen pixels) the pointer must be to a selected connector's end to take it. */
const END_GRAB = 9;
/** A section's name is typed in room for this many world units at least, however short the name was. */
const EDITING_NAME_WIDTH = 180;
/** The grid's light and strong lines (6.2a): ink this strong on the paper. */
const GRID_LIGHT = 0.1;
const GRID_STRONG = 0.24;
const QUICK_LABEL: Readonly<Record<Side, () => string>> = {
  top: () => t('canvas.quick.top'),
  right: () => t('canvas.quick.right'),
  bottom: () => t('canvas.quick.bottom'),
  left: () => t('canvas.quick.left'),
};

type Gesture =
  | { kind: 'pan'; last: Point }
  // `origins` is everything that moves (a section's contents too); `lead` the ones picked, which snap, and `targets` the lines they snap to.
  // `anchors` (6.2a): the lead's own snap points where they started (null when none gives them), and `anchorTargets` the other items' they join.
  | { kind: 'move'; start: Point; screen: Point; origins: Map<string, Geometry>; lead: string[]; targets: WorldRect[] | null; moved: boolean; collapseTo: string | null; anchors?: Point[] | null; anchorTargets?: Point[] }
  | { kind: 'marquee'; start: Point; screen: Point; base: string[]; moved: boolean }
  | { kind: 'draw'; tool: PlaceTool | HostToolId; start: Point; screen: Point; targets: WorldRect[] | null; moved: boolean }
  // A connector drawn (the tool, or a "+" handle) or one of its ends dragged: `fixed` stays, the other end follows the pointer.
  | { kind: 'connect'; id: string | null; fixed: LinkEnd; moving: 'from' | 'to'; screen: Point; moved: boolean; quick: string | null; quickSide: Side | null }
  // A crop drag (6.5.7b): a handle pressed with Ctrl (⌘) on an item with a picture of its own, its box and crop as it began.
  | { kind: 'crop'; id: string; anchor: string; start: Point; screen: Point; origin: Geometry; crop: CropRect; min: number; moved: boolean };

/** A connector being drawn or re-ended: the ends as the pointer makes them, and the side it would join. */
interface ConnectDraft {
  id: string | null;
  from: LinkEnd;
  to: LinkEnd;
  mark: Point | null;
}

export interface CanvasProps {
  /** The board's name: the container's label. */
  label: string;
  /** Back to front: the first is drawn at the back. */
  items: readonly CanvasItem[];
  selection: readonly string[];
  onSelectionChange: (ids: string[]) => void;
  tool: Tool;
  onToolChange: (tool: Tool) => void;
  viewport: Viewport;
  onViewportChange: (view: Viewport) => void;
  /** A finished move, resize, rotate or nudge: every item it changed, once. May resolve when the edit is written. */
  onGeometry: (changes: GeometryChange[]) => unknown;
  /** An arrow key's nudge, as a distance: the host adds it to the items as they are when the edit is written. */
  onNudge: (ids: string[], dx: number, dy: number) => unknown;
  /**
   * An item drawn, clicked into place or placed with Enter (`by` the key: 6.2b), by the tool that placed it. The tool
   * goes back to Select, unless this gives back `false`: the host placed nothing and keeps the tool (6.2b review).
   */
  onCreate: (geometry: Geometry, tool: PlaceTool | HostToolId, by?: 'pointer' | 'key') => unknown;
  /** Enter or a double-click on an editable item (text, sticky): the host edits it in place. */
  onEdit?: (id: string) => void;
  /** The item being edited in place, if any: the host draws its editor over it (renderEditor). */
  editing?: string | null;
  /** The editor for the item being edited, given the zoom; it fills the item's box on screen, turned as the item is. */
  renderEditor?: (item: CanvasItem, zoom: number) => ReactNode;
  /** Enter or a double-click on an openable item (a video card, a link card): the host opens it. */
  onOpen?: (id: string) => void;
  /**
   * Something pasted into the focused canvas (⌘V): the system clipboard's data, and where the pointer is in world units
   * (null when it's off the canvas). True when the host took it (a picture, an address); otherwise the canvas pastes
   * the items it copied.
   */
  onPasteData?: (data: DataTransfer, at: Point | null) => boolean;
  /**
   * The items were copied or cut: the host marks the system clipboard as the app's own (so a stale address or picture
   * there can't win over them), in the copy event's data when there is one, else best effort with none. False: the copy
   * took nothing (6.9 review, L8), and the copy event is left alone, so the system clipboard keeps what it held.
   */
  // `unknown`, so a host that marks and returns nothing (a board's marker) passes as it is; only `false` counts.
  onSystemCopy?: (data: DataTransfer | null, native: Event | null) => unknown;
  /**
   * The point-to-point run as it is now (6.9 review, L4), null when there is none: its tool and fixed points, in world
   * units. Told on every change, so a host reads a run's first point from the run itself, never from a pointer press
   * (a pan, the minimap and the zoom buttons press too, and Backspace can take the point off again).
   */
  onPathDraft?: (run: PathDraft | null) => void;
  onCommand: (command: CanvasCommand) => void;
  /** The connectors (5.2), back to front: drawn under the items, picked within 6 px of their path, each end following its item live. */
  links?: readonly CanvasLink[];
  /** A connector drawn, or one of its ends dragged, finished (the host writes it). */
  onConnect?: (drop: ConnectDrop) => unknown;
  /** The "+" handle on a quick-create item, or ⌘⌥ + an arrow: make a connected copy on that side (the host does it). */
  onQuickCreate?: (id: string, side: Side) => void;
  /** Whether Paste has something to paste (the host keeps the clipboard). */
  canPaste: boolean;
  /** What the last layout command did, in words ("Aligned 3 items left"): read out in place of the selection until that changes. */
  announcement?: string;
  /**
   * Fixed colours for the world, the items' defaults, the selection and the handles, in place of the theme's: a host
   * whose content is never themed (a board) gives its own paper and ink. The controls around the canvas still follow the theme.
   */
  fixedColours?: CanvasColours;
  /**
   * Paper or Dark (6.5.1): given, a Paper and Dark pair sits just above the zoom's box and hands the choice back. A view only:
   * the host keeps it on this computer and passes the palette for it as `fixedColours`; nothing goes into the project.
   * Left out (a host with no such choice), no pair shows.
   */
  view?: { value: CanvasViewChoice; onChange: (view: CanvasViewChoice) => void };
  /**
   * Trackpad mode (6.5.3): given, the wheel follows it (src/ui/canvas/wheel.ts) and a Trackpad switch sits beside the
   * Paper and Dark pair, handing the choice back; the host keeps it on this computer. Left out, the wheel reads as it
   * always has (trackpad mode on) and no switch shows.
   */
  trackpad?: { value: boolean; onChange: (on: boolean) => void };
  /**
   * A board's dot grid (6.5.7a): given, a Grid and a Snap to grid switch sit beside the Trackpad switch, with the spacing
   * shown; with `on`, dots are drawn behind every item in `ink` (dotGrid.ts), and with `snap` too, a drag's top-left
   * corner and a resize handle snap to them. A view only: the host keeps it on this computer and nothing is written but
   * the geometry a gesture ends in. Left out (a plan, which has its own grid), none of it shows or acts.
   */
  dotGrid?: { on: boolean; snap: boolean; ink: string; onChange: (next: { on?: boolean; snap?: boolean }) => void };
  /**
   * The ink of each connector with no colour of its own, by id, where the host wants other than the canvas's ink (6.5.1
   * round 3: a board's connector inside a white page in the Dark view). Left out (a plan), every one is the canvas's ink.
   */
  linkInk?: ReadonlyMap<string, string>;
  /** A host's own tools (6.2a): their letters take the place of a board's. */
  tools?: readonly ToolSpec[];
  /** A real scale (6.2a): a grid, rulers and a scale bar, grid snapping, and the scale bar as the zoom label. */
  scale?: CanvasScale;
  /**
   * The m | ft switch by the scale bar (Kevin, Nov 18): given with a `scale`, a pair of pressed-or-not buttons follows the
   * scale bar in the zoom's box and hands the unit picked back. A view of this computer's, as Paper and Dark are: the host
   * keeps it (Plan units) and applies it at once; the file holds metres whatever it shows. Left out, none shows.
   */
  scaleUnits?: { value: PlanUnit; onChange: (unit: PlanUnit) => void };
  /** How far the view zooms (a board's 10% to 800% without). */
  zoomLimits?: ZoomLimits;
  /**
   * A point-to-point tool's run finished (Enter, a double-click, Escape, another tool, or the canvas going away: a host
   * keys its canvas per view, so a run never outlives the view it began in): its fixed points, two or more, world units.
   * A run's clicks join the items' `snapPoints`.
   */
  onPath?: (points: Point[], tool: HostToolId) => unknown;
  /**
   * Where a move puts what it moves (6.2b, a plan's doors and windows): the moving items' geometry as the pointer and
   * the snapping made it, and how it snaps (Alt fine, ⌘ or Ctrl off); the host gives back what is drawn and written in
   * its place, which may hold items moving with them (an opening on a moving wall). Without it, a move is as made.
   */
  constrainMove?: (moving: ReadonlyMap<string, Geometry>, snap: GridSnap) => ReadonlyMap<string, Geometry>;
  /** The pointer over the canvas with no gesture under way, world units; null once it leaves (6.2b: a door's preview). */
  onHover?: (at: Point | null) => void;
  /** A key the canvas has no use for, offered to the host first: true when it took it (6.2b: F flips a door's swing). */
  onKey?: (event: KeyLike & { repeat: boolean }) => boolean;
  /**
   * The least size, world units, the handles make an item (6.5 review: a plan's 1 cm, where a flag is 5 cm deep). Left
   * out (a board), it is 8 as it always was.
   */
  minSize?: number;
  /**
   * Items the host draws anew while a gesture is under way (6.18 review: a plan's cones and beams cut by the walls live):
   * given the live geometry of what a drag moves (its draft) or the handles turn or resize, the items that draw
   * differently now, by id, each with its geometry as the host has it (the canvas puts a dragged one where the drag
   * has it). Asked on every step of a gesture, and with null when none is under way. Nothing is written: the gesture
   * still ends in one onGeometry. Left out (a board), nothing is drawn anew.
   */
  liveItems?: (live: ReadonlyMap<string, Geometry> | null, by: LiveBy, seen: WorldRect | null) => ReadonlyMap<string, CanvasItem>;
  /** What liveItems drew anew, told after the canvas drew it (null for none): the host's tests read it there. */
  onLiveDrawn?: (made: ReadonlyMap<string, CanvasItem> | null) => void;
  /**
   * The screen pixels the host's tools' strip takes along the canvas's left edge, its gap included (6.5.2 round 2): Fit
   * all and Fit selection fit into the part right of it, so nothing fitted lies under the strip. Left out, none.
   */
  insetLeft?: number;
  /**
   * F6 with something selected (S5.1): the host moves the focus to the fields that edit the selection, and says whether
   * it did. Left out, F6 is the browser's.
   */
  onNextPane?: () => boolean;
  /**
   * Whether the middle of the view, where the keyboard places an item or starts a run, is the middle of what is seen
   * right of `insetLeft` (a plan, whose first view is centred there too) rather than the canvas's own middle (a board).
   */
  insetMiddle?: boolean;
  /**
   * Crop (6.5.7b): given, an item with a `crop` (a board's picture) picked by itself, not locked, is cropped by a handle
   * dragged with Ctrl (⌘ on a Mac) held as the drag starts: the dragged side moves over the picture, the opposite one
   * stays, the picture keeps its size on the board (cropping.ts), Shift keeps the crop's proportions and Escape cancels.
   * Told once, on release, with the item's new box and crop. Its middle handles show too, a plain drag of one keeping its
   * proportions. Left out (a plan), the handles resize exactly as before.
   */
  onCrop?: (id: string, geometry: Geometry, crop: CropRect) => unknown;
  /** The host's own entries in the right-click menu for the selection (6.5.7b: Reset crop). Left out, none. */
  menuActions?: (selection: readonly string[]) => readonly MenuAction[];
}

/** The items as boxes for snapping, back to front. */
/** Whether a point picks a connector: within 6 screen px of its line (and half its width), or on its label's patch. */
const linkHit = (r: ResolvedLink, p: Point, zoom: number): boolean =>
  pathHits(r.path, p, PICK_DISTANCE / zoom + r.link.width / 2) ||
  (r.patch !== null && p.x >= r.patch.x && p.x <= r.patch.x + r.patch.width && p.y >= r.patch.y && p.y <= r.patch.y + r.patch.height);
const pathBoundsOf = (r: ResolvedLink): WorldRect => pathBounds(r.path);
const boxesOf = (items: readonly CanvasItem[]) => items.map((item) => ({ id: item.id, box: item }));

/** The geometry alone of an item, as a gesture keeps it. */
const geometryOf = (item: Geometry): Geometry => ({ x: item.x, y: item.y, width: item.width, height: item.height, rotation: item.rotation });

/** What moves when these are picked: they, and what each picked section holds (once, whoever else picked it). */
function movingWith(ids: readonly string[], all: readonly CanvasItem[]): Map<string, Geometry> {
  const picked = new Set(ids);
  const moving = new Map<string, Geometry>();
  for (const item of all) if (picked.has(item.id)) moving.set(item.id, geometryOf(item));
  for (const item of all) {
    if (!item.section || !picked.has(item.id)) continue;
    const inside = new Set(sectionContents(item, all));
    for (const other of all) if (inside.has(other.id) && !moving.has(other.id)) moving.set(other.id, geometryOf(other));
  }
  return moving;
}

const isMac = () => typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

/** The GestureEvent WebKit sends for a trackpad pinch. */
interface PinchEvent extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

export function Canvas({
  label,
  items,
  selection,
  onSelectionChange,
  tool,
  onToolChange,
  viewport,
  onViewportChange,
  onGeometry,
  onNudge,
  onCreate,
  onEdit,
  editing = null,
  renderEditor,
  onOpen,
  onPasteData,
  onSystemCopy,
  onPathDraft,
  links = [],
  onConnect,
  onQuickCreate,
  onCommand,
  canPaste,
  announcement = '',
  fixedColours,
  view: canvasView,
  trackpad,
  dotGrid,
  linkInk,
  tools,
  scale,
  scaleUnits,
  zoomLimits,
  onPath,
  constrainMove,
  onHover,
  onKey,
  minSize = MIN_SIZE,
  liveItems,
  onLiveDrawn,
  insetLeft = 0,
  onNextPane,
  insetMiddle = false,
  onCrop,
  menuActions,
}: CanvasProps) {
  const limits = zoomLimits ?? BOARD_ZOOM;
  const themed = useCanvasColours();
  const colours = fixedColours ?? themed;
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<Konva.Stage>(null);
  const transformer = useRef<Konva.Transformer>(null);
  const nodes = useRef(new Map<string, Konva.Group>());
  const gesture = useRef<Gesture | null>(null);
  const space = useRef(false);
  // The pointer's place on the canvas in screen pixels: turned into world units when a paste needs it, so a view that
  // moved under a still pointer (a scroll) pastes where the pointer is now.
  const pointer = useRef<Point | null>(null);
  // Counts the commits and the moves begun, so only the latest gesture's finished write clears the drawing's hold.
  const generation = useRef(0);
  const pasteTurn = useRef(0);
  const pasteArmed = useRef(0);
  const pasteFallen = useRef(false);
  const canPasteRef = useRef(canPaste);
  const fallenTimer = useRef<number | undefined>(undefined);
  /** A paste the key made itself drops the paste event that may follow it, for a moment or until the key is let go. */
  const holdFallen = (on: boolean) => {
    window.clearTimeout(fallenTimer.current);
    pasteFallen.current = on;
    if (on) {
      fallenTimer.current = window.setTimeout(() => {
        pasteFallen.current = false;
      }, 300);
    }
  };
  const [size, setSize] = useState<Size>({ width: 640, height: 400 });
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [panning, setPanning] = useState(false);
  const [shift, setShift] = useState(false);
  const [draft, setDraft] = useState<ReadonlyMap<string, Geometry> | null>(null);
  const [preview, setPreview] = useState<{ kind: 'marquee' | 'draw'; rect: WorldRect } | null>(null);
  const [menu, setMenu] = useState<{ at: Point; world: Point } | null>(null);
  const [minimap, setMinimap] = useState(false);
  const [connecting, setConnecting] = useState<ConnectDraft | null>(null);
  // The snap guides of a move or a drawing, for as long as the gesture lasts (5.3).
  const [guides, setGuides] = useState<readonly Guide[]>([]);
  // Where the items being resized or turned by the handles are right now, so the connectors follow before the gesture ends.
  const [transforming, setTransforming] = useState<{ key: string; live: ReadonlyMap<string, Geometry> } | null>(null);
  // A crop drag's live box and crop (6.5.7b), held after release until its write lands, as a move's draft is.
  const [cropLive, setCropLive] = useState<CropLive | null>(null);
  // A point-to-point run (6.2a), in a ref too so the handlers always read it as it is now.
  const [path, setPathState] = useState<PathDraft | null>(null);
  const pathRef = useRef<PathDraft | null>(null);
  const setPath = (next: PathDraft | null) => {
    const was = pathRef.current;
    pathRef.current = next;
    setPathState(next);
    if (next !== was) onPathDraft?.(next);
  };
  // When a double-click's second press finished a run, so the dblclick right after it isn't taken as another.
  const doubleFinished = useRef<number | null>(null);
  // What the run said last for a screen reader (a typed length taken or refused).
  const [pathSaid, setPathSaid] = useState('');
  const describedBy = useId();

  // The handles' live geometry counts only for the selection it was made on.
  const liveBoxes = transforming && transforming.key === selection.join('|') ? transforming.live : null;
  // What the host draws anew for the gesture under way (a plan's cut cones: liveItems), none for a board.
  // Told the part of the world in view: an item out of it needn't be drawn anew mid-gesture (6.18 last review).
  const seen = useMemo(() => visibleWorld(viewport, size), [viewport, size]);
  const remade = useMemo(() => remadeFor(liveItems, draft, liveBoxes, seen), [liveItems, draft, liveBoxes, seen]);
  // Only an item the gesture moves (or the host draws anew for it) is a new object: the others stay the items they were,
  // so what is drawn for them is kept (5.7).
  // A crop drag's item at its live box, drawn with its live crop (none without onCrop: a plan's list is as it was).
  const shown = useMemo(() => withCropLive(shownWith(items, draft, remade), cropLive), [items, draft, remade, cropLive]);
  // The host told what was drawn anew once it is drawn (for its tests), never while drawing.
  useLayoutEffect(() => {
    onLiveDrawn?.(remade && remade.size > 0 ? remade : null);
  }, [remade, onLiveDrawn]);
  // Sections are drawn under the connectors and the other items; each group keeps the board's order among itself (5.3).
  const sectionsShown = useMemo(() => drawOrder(shown.filter((item) => item.section)), [shown]);
  const itemsShown = useMemo(() => shown.filter((item) => !item.section), [shown]);
  // What a click, a marquee, Tab and Select all can pick: a locked item is drawn, never picked (6.2a).
  const pickSections = useMemo(() => pickable(sectionsShown), [sectionsShown]);
  const pickPlain = useMemo(() => pickable(itemsShown), [itemsShown]);
  // The connectors, each end joined to its item as it is drawn now (a drag's draft included), so they follow live.
  // A cache the render fills as it goes: it only saves routing and making shapes again, never changes what is drawn.
  const [routes] = useState(() => new Map<string, RouteEntry>());
  const resolved = useMemo(
    (): ResolvedLink[] => resolveLinks({ links, items, shown, draft, connecting, editing, liveBoxes, routes }),
    [links, items, draft, shown, connecting, editing, liveBoxes, routes],
  );
  // A connector being drawn is shown with the others, lighter.
  const drawing = useMemo((): ResolvedLink | null => {
    if (!connecting || connecting.id !== null) return null;
    const boxes = new Map(shown.map((item) => [item.id, item]));
    const a = anchorOf(boxes, connecting.from);
    const b = anchorOf(boxes, connecting.to);
    if (!a || !b) return null;
    const path = routeBetween(a, b, 'straight');
    return { link: { id: '', label: '', from: connecting.from, to: connecting.to, route: 'straight', startHead: 'none', endHead: 'arrow', color: null, width: 1.5, text: '' }, path, middle: pathMiddle(path), patch: null };
  }, [connecting, shown]);
  const view = viewport;
  // What the items are drawn for: the zoom once a wheel or pinch has held still for a moment. A picture changes size by the zoom
  // (the stored one up close), and during a zoom that would redraw every item on every wheel step; the level already drawn
  // stays until the zoom settles (5.7, decision 4). Any other jump (Fit, Reset, the keys) is applied at once. Items that come
  // into view meanwhile are drawn at the smaller of this and the live zoom (ItemNodes), so a zoom out never asks them for full size.
  const [drawZoom, setDrawZoom] = useState(viewport.zoom);
  const wheeledAt = useRef(-Infinity);
  useEffect(() => {
    const settle = createZoomSettle(
      ZOOM_SETTLE,
      (zoom) => {
        setDrawZoom(zoom);
      },
      () => gesture.current !== null,
    );
    settle.follow(viewport.zoom, performance.now() - wheeledAt.current < WHEEL_WINDOW);
    return settle.cancel;
  }, [viewport.zoom]);
  // The screen's pixel ratio (a picture picks its size by it): kept, and read again when the window moves to another screen.
  const [ratio, setRatio] = useState(() => window.devicePixelRatio);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(`(resolution: ${String(ratio)}dppx)`);
    const changed = () => {
      setRatio(window.devicePixelRatio);
    };
    query.addEventListener('change', changed);
    return () => {
      query.removeEventListener('change', changed);
    };
  }, [ratio]);
  const register: RegisterNode = useCallback((id, node) => {
    if (node) nodes.current.set(id, node);
    else nodes.current.delete(id);
  }, []);
  // A plan's items are made for a settled zoom a slice a frame (ItemNodes' catch-up), in renders of their list alone: each
  // fits the screen-sized nodes again, so one just made is at scale 1 and one still waiting stays scaled for the live zoom.
  // How many still wait is on the frame for the end-to-end tests (`data-stale`).
  const waiting = useRef({ sections: 0, plain: 0 });
  const listDrawn = useCallback((list: 'sections' | 'plain', stale: number, liveZoom: number) => {
    waiting.current[list] = stale;
    const now = stage.current;
    if (now && fitScreenSized(now, liveZoom)) now.batchDraw();
    const total = String(waiting.current.sections + waiting.current.plain);
    const element = frame.current;
    if (element && element.dataset.stale !== total) element.dataset.stale = total;
  }, []);
  const sectionsDrawn = useCallback((stale: number, liveZoom: number) => {
    listDrawn('sections', stale, liveZoom);
  }, [listDrawn]);
  const plainDrawn = useCallback((stale: number, liveZoom: number) => {
    listDrawn('plain', stale, liveZoom);
  }, [listDrawn]);
  const world = visibleWorld(view, size);
  // What is drawn: the items that meet the view, and always the selected ones, so the handles have every node.
  const pickedSet = new Set(selection);
  // A section's name tab counts as part of it, or its name would vanish while the section's corner is just off the view;
  // so does what an item draws past its box (6.4: a camera's cone), or the cone would vanish with its camera's box.
  const drawn = drawnItems(shown, pickedSet, world);
  // A picked item out of the view is still drawn (its handles need the node), but not as in view: its picture stays small.
  // One that draws the same in view and out of it (a plan's) is never drawn as out of it: nothing to tell its drawing.
  const awayFrom = (list: readonly CanvasItem[]) => list.filter((item) => item.sameInAndOut !== true && !rectsMeet(boundsFor(item), world)).map((item) => item.id).join('|');
  // A plan's items stay mounted out of view, hidden (6.11: culling.ts, mountedItems); a board's are mounted while drawn.
  const mounted = mountedItems(shown, drawn);
  const drawnSections = mounted.items.filter((item) => item.section);
  const drawnPlain = mounted.items.filter((item) => !item.section);
  const handleIds = tool === 'select' ? selection.filter((id) => drawn.some((item) => item.id === id)) : [];
  const handleKey = handleIds.join('|');
  // Konva turns a group resized from the side handles into a skew once the items are turned differently: with mixed
  // rotations only the corners work, and they keep the proportions.
  // A group's box is axis-aligned, so it also counts when any item is turned off the right angles: stretching those
  // unevenly would skew them, and on release the saved rotation would change.
  const turned = handleIds.map((id) => shown.find((item) => item.id === id)?.rotation ?? 0);
  const mixed = handleIds.length > 1 && (new Set(turned).size > 1 || turned.some((r) => r % 90 !== 0));
  // Pictures and video cards keep their shape: corners only, but for one picture picked by itself with a host that crops
  // (cropOne below: all eight, a middle one keeping the proportions).
  const locked = handleIds.some((id) => shown.find((item) => item.id === id)?.keepRatio === true);
  // A door or window (6.2b) takes its shape and turn from its wall: no anchors and no turning while one is picked.
  const moveOnly = handleIds.some((id) => shown.find((item) => item.id === id)?.moveOnly === true);
  // A wall picked by itself (6.19c), a standing flag or frame or a measure (6.17 review) is about as thick as an anchor or
  // thinner: the anchors on the middle of its long sides would sit on its centre line and take the press meant to move
  // it, so it has none there; its ends keep theirs. A group's box is the group's, not the item's, and keeps all eight.
  const endsOnly = handleIds.length === 1 && shown.find((item) => item.id === handleIds[0])?.endsOnly === true;
  // A plan's sun path (6.6) is never turned, a door or window takes its turn from its wall, and a section is always
  // upright: no rotate handle while one is picked (turnsByHandle).
  const turnable = turnsByHandle(shown, handleIds);
  // One item with a picture of its own picked by itself, with a host that crops (6.5.7b): all eight handles, so any side
  // can be cropped; a plain drag of a middle one keeps the proportions (sideKeepingRatio), as the corners do.
  // The same rule as the gesture's (soleCropItem): a picture and a connector picked together show no middle handles.
  const cropOne = onCrop !== undefined && handleIds.length === 1 && soleCropItem(selection, shown) !== undefined;

  // What the handlers read, as it is now: they are set up once and must never act on an old view.
  const trackpadOn = trackpad?.value ?? true;
  // The dots' spacing at this zoom (6.5.7a): what is drawn, labelled and snapped to. Snap acts only while the grid shows.
  const dotsShown = dotGrid?.on === true;
  const dotStep = dotSpacing(viewport.zoom);
  const dotSnap = dotSnapSpacing(dotGrid, viewport.zoom);
  // Whether the handles keep the proportions (their keepRatio) and Shift is down: a corner then snaps by its box.
  const keepsRatio = mixed || locked;
  const shiftHeld = shift;
  const latest = useRef({ items, shown, sectionsShown, itemsShown, pickSections, pickPlain, resolved, selection, tool, viewport, size, draft, onViewportChange, onToolChange, onPath, limits, scale, trackpadOn, dotSnap, keepsRatio, shiftHeld });
  useLayoutEffect(() => {
    canPasteRef.current = canPaste;
    latest.current = { items, shown, sectionsShown, itemsShown, pickSections, pickPlain, resolved, selection, tool, viewport, size, draft, onViewportChange, onToolChange, onPath, limits, scale, trackpadOn, dotSnap, keepsRatio, shiftHeld };
  });

  // What is drawn sized on screen (screenSized.ts: a plan's labels) keeps its size at every step of a zoom, without being
  // drawn again until the zoom settles. A board draws none: nothing to scale. And a plan's items out of view are hidden,
  // still mounted, and shown again as they come back into view (mountedItems); a board has none hidden.
  useLayoutEffect(() => {
    const now = stage.current;
    let changed = now !== null && fitScreenSized(now, viewport.zoom);
    // What the nodes are now, for the end-to-end tests (the canvas is pixels): items mounted hidden, and items shown.
    let hiddenNow = 0;
    let shownNow = 0;
    for (const item of mounted.items) {
      const own = nodes.current.get(item.id);
      if (item.sameInAndOut === true) {
        const show = !mounted.hidden.has(item.id);
        for (const key of [item.id, beyondKey(item.id)]) {
          const node = nodes.current.get(key);
          if (node && node.visible() !== show) {
            node.visible(show);
            changed = true;
          }
        }
      }
      if (own) {
        if (own.visible()) shownNow += 1;
        else hiddenNow += 1;
      }
    }
    if (changed) now?.batchDraw();
    const element = frame.current;
    if (element && element.dataset.hidden !== String(hiddenNow)) element.dataset.hidden = String(hiddenNow);
    if (element && element.dataset.shown !== String(shownNow)) element.dataset.shown = String(shownNow);
  });

  // The canvas follows the tile's size.
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => {
      setSize({ width: Math.max(80, Math.round(element.clientWidth)), height: Math.max(80, Math.round(element.clientHeight)) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  const local = (event: { clientX: number; clientY: number }): Point => {
    const box = frame.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };
  const worldOf = (screen: Point): Point => toWorld(latest.current.viewport, latest.current.size, screen);

  // Shift snaps a rotation to 15 degrees and keeps the proportions in a resize.
  useEffect(() => {
    const track = (event: KeyboardEvent) => {
      setShift(event.shiftKey);
    };
    const clear = () => {
      setShift(false);
      space.current = false;
      setSpaceHeld(false);
      // A crop drag under way when the window loses focus is cancelled (6.5.7b round 2): its release may never come.
      if (gesture.current?.kind === 'crop') {
        gesture.current = null;
        setCropLive(null);
      }
    };
    window.addEventListener('keydown', track);
    window.addEventListener('keyup', track);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', track);
      window.removeEventListener('keyup', track);
      window.removeEventListener('blur', clear);
    };
  }, []);

  // The wheel and a trackpad pinch. Native listeners, since React's wheel handler is passive and can't stop the page
  // zooming. Chromium sends a pinch as Ctrl + wheel; WebKit sends gesturestart and gesturechange (and may send the
  // wheel too, which is ignored between gesturestart and gestureend so it doesn't zoom twice). Set up once: everything
  // it reads comes through `latest`, so a gesture in progress never loses its start zoom. What a wheel does, by trackpad
  // mode (6.5.3), is wheel.ts's.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const at = (event: { clientX: number; clientY: number }): Point => {
      const box = element.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let startZoom = 1;
    let pinching = false;
    // Whether the Control key is down, as the key events say: with trackpad mode off, a Ctrl-flagged wheel with it up is
    // a pinch (src/ui/canvas/wheel.ts). Caught before anything else can stop a key's event on its way.
    let controlDown = false;
    const onKeyEvent = (event: KeyboardEvent) => {
      controlDown = event.ctrlKey;
    };
    const onBlur = () => {
      controlDown = false;
    };
    const onWheel = (event: WheelEvent) => {
      // Always, in both modes: the page never scrolls, and Ctrl or ⌘ + wheel never zooms the webview itself.
      event.preventDefault();
      // Mid-gesture (WebKit's pinch), any Ctrl- or ⌘-flagged wheel is the pinch's own, whatever its delta and the mode:
      // left alone, so the pinch neither zooms twice nor moves the view under the fingers.
      if (pinching && (event.ctrlKey || event.metaKey)) return;
      const { viewport: view, size: box, onViewportChange: change, limits: range, trackpadOn } = latest.current;
      const action = wheelAction(event, trackpadOn, controlDown);
      if (action.kind === 'pan') {
        change(panBy(view, action.dx, action.dy));
        return;
      }
      wheeledAt.current = performance.now();
      change(zoomAround(view, box, view.zoom * action.factor, at(event), range));
    };
    const onPinchStart = (event: Event) => {
      event.preventDefault();
      pinching = true;
      startZoom = latest.current.viewport.zoom;
    };
    const onPinch = (event: Event) => {
      event.preventDefault();
      const pinch = event as PinchEvent;
      wheeledAt.current = performance.now();
      const { viewport: view, size: box, onViewportChange: change, limits: range } = latest.current;
      change(zoomAround(view, box, startZoom * pinch.scale, at(pinch), range));
    };
    const onPinchEnd = (event: Event) => {
      event.preventDefault();
      pinching = false;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('gesturestart', onPinchStart);
    element.addEventListener('gesturechange', onPinch);
    element.addEventListener('gestureend', onPinchEnd);
    window.addEventListener('keydown', onKeyEvent, true);
    window.addEventListener('keyup', onKeyEvent, true);
    window.addEventListener('blur', onBlur);
    return () => {
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('gesturestart', onPinchStart);
      element.removeEventListener('gesturechange', onPinch);
      element.removeEventListener('gestureend', onPinchEnd);
      window.removeEventListener('keydown', onKeyEvent, true);
      window.removeEventListener('keyup', onKeyEvent, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // WebKit fires paste, copy and cut events on a plain focused element only if it is told they are welcome.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const welcome = (event: Event) => {
      if (event.target === element) event.preventDefault();
    };
    for (const name of ['beforepaste', 'beforecopy', 'beforecut']) element.addEventListener(name, welcome);
    return () => {
      for (const name of ['beforepaste', 'beforecopy', 'beforecut']) element.removeEventListener(name, welcome);
    };
  }, []);

  // The handles are given their nodes only when the picked ones change: Konva detaches and resets a transform in
  // progress when its nodes are set again (pressing Shift mid-turn would do it).
  /**
   * Where the handles are, for the end-to-end tests (6.5.7b round 2; the canvas is pixels): `data-handles` on the frame,
   * each shown anchor's middle in the stage's pixels, or nothing while none shows. Written once the items have held still
   * for a moment, never with each change (6.26): written with every change, it was eight look-ups in the handles and a
   * string on every edit, pointer move and key repeat, in the build the performance run measures. A held key or a drag
   * now takes the attribute off once and puts the write off; the tests wait for the handles to be where they expect, so
   * they read it once it lands, and never a value from before the change.
   * (Answering the attribute only when it is read can't be done: Playwright reads from its own world, which sees the
   * page's elements and none of the page's own functions on them.) In development builds only.
   */
  const handlesTimer = useRef<number | undefined>(undefined);
  const reportHandles = () => {
    if (!import.meta.env.DEV) return;
    // Taken off at once (round 2), one write for a whole burst: until the settled value is written, a test reads none,
    // never the handles as they were before the change.
    const shownNow = frame.current;
    if (shownNow?.hasAttribute('data-handles')) shownNow.removeAttribute('data-handles');
    window.clearTimeout(handlesTimer.current);
    handlesTimer.current = window.setTimeout(() => {
      const tr = transformer.current;
      const element = frame.current;
      if (!tr || !element) return;
      const at: Record<string, { x: number; y: number }> = {};
      if (tr.nodes().length > 0) {
        for (const name of HANDLE_ANCHORS) {
          const anchor = tr.findOne(`.${name}`);
          if (!anchor?.visible()) continue;
          const point = anchor.getAbsolutePosition();
          at[name] = { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 };
        }
      }
      element.dataset.handles = JSON.stringify(at);
    }, HANDLES_REPORT_AFTER);
  };
  useEffect(
    () => () => {
      window.clearTimeout(handlesTimer.current);
    },
    [],
  );
  useLayoutEffect(() => {
    const tr = transformer.current;
    if (!tr) return;
    tr.nodes(handleIds.map((id) => nodes.current.get(id)).filter((n): n is Konva.Group => n !== undefined));
    tr.getLayer()?.batchDraw();
    reportHandles();
    // handleIds is read through its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleKey]);
  // And follow the items when they move or are resized under the handles (a nudge, an undo, a drag's draft).
  useLayoutEffect(() => {
    const tr = transformer.current;
    if (!tr || tr.nodes().length === 0) return;
    tr.forceUpdate();
    tr.getLayer()?.batchDraw();
    reportHandles();
  }, [shown]);

  const commit = (real: GeometryChange[]) => {
    generation.current += 1;
    if (real.length === 0) {
      setDraft(null);
      return;
    }
    const mine = generation.current;
    setDraft(new Map(real.map((c) => [c.id, c])));
    // The drawing holds the new place until the edit is written and the records say the same; a later gesture's own
    // hold is not let go by this one finishing. Whether it changes anything is the host's to say when it writes, from
    // the records as they are then (a change that equals them writes no step).
    void Promise.resolve(onGeometry(real)).finally(() => {
      if (generation.current === mine) setDraft(null);
    });
  };

  // The handles' live geometry for the nodes they hold, as onTransformEnd would write it.
  // An axis the gesture didn't scale keeps its size (a turn never grows a thin item), one it did is at least the host's least.
  const nodeGeometry = (g: Geometry, node: Konva.Group): Geometry => {
    const width = handledSize(g.width, node.scaleX(), minSize);
    const height = handledSize(g.height, node.scaleY(), minSize);
    return { x: tidy(node.x() - width / 2), y: tidy(node.y() - height / 2), width, height, rotation: normalisedRotation(node.rotation()) };
  };
  // What is sized on screen in the items the handles hold goes back to its own size while they turn or resize them (6.11
  // review, L2): its anchor was worked out for the turn committed, not the live one, so a scale left on from a zoom not yet
  // settled would carry a label off its item. At scale 1 it sits where React put it; it is made again when the gesture ends.
  const heldNodes = (): Konva.Node[] =>
    latest.current.selection.flatMap((id) => [nodes.current.get(id), nodes.current.get(beyondKey(id))].filter((node): node is Konva.Group => node !== undefined));
  /**
   * The handle being dragged and whether the handles are upright, when dot snap acts on it (6.5.7a): never the rotate
   * handle, never a turned box. Ctrl (⌘) changes nothing here: it frees a MOVE only, and a handle with it is 6.5.7b's.
   */
  const dotAnchor = (): string | null => {
    const tr = transformer.current;
    const anchor = tr?.getActiveAnchor() ?? null;
    const upright = tr !== null && Math.abs(normalisedRotation(tr.rotation())) < 0.01;
    return latest.current.dotSnap === null || anchor === null || anchor === 'rotater' || !upright ? null : anchor;
  };
  /** Whether a corner drag keeps the proportions now: the selection's own (a picture, mixed turns) or Shift held. */
  const ratioKept = (): boolean => latest.current.keepsRatio || latest.current.shiftHeld;
  /**
   * A resize handle's place, in the stage's pixels, pulled onto the board's dots (6.5.7a); as the pointer has it
   * otherwise. A corner that keeps the proportions is left alone here: Konva projects it onto the diagonal after this,
   * so it is snapped in the box (keptRatioBox) instead.
   */
  const dotHandleBound = (_was: Konva.Vector2d, next: Konva.Vector2d): Konva.Vector2d => {
    const anchor = dotAnchor();
    const { dotSnap: spacing, viewport: now, size: box } = latest.current;
    if (anchor === null || spacing === null) return next;
    const axes = handleAxes(anchor);
    if (axes.x && axes.y && ratioKept()) return next;
    return toScreen(now, box, dotHandle(toWorld(now, box, next), anchor, spacing, now.zoom));
  };
  /**
   * The box a proportional corner drag makes, onto the dots (6.5.7a): after Konva's own projection, where nothing undoes
   * it. The axis whose dot is nearer takes it and the other follows from the box's ratio, the corner opposite staying.
   */
  const keptRatioBox = (was: TransformBox, next: TransformBox): TransformBox => {
    const anchor = dotAnchor();
    const { dotSnap: spacing, viewport: now, size: box } = latest.current;
    if (anchor === null || spacing === null || !ratioKept() || Math.abs(next.rotation) > 1e-6) return next;
    const axes = handleAxes(anchor);
    if (!axes.x || !axes.y || was.height <= 0 || next.width <= 0 || next.height <= 0) return next;
    const left = anchor.endsWith('left');
    const top = anchor.startsWith('top');
    const fixed = toWorld(now, box, { x: left ? next.x + next.width : next.x, y: top ? next.y + next.height : next.y });
    const moving = toWorld(now, box, { x: left ? next.x : next.x + next.width, y: top ? next.y : next.y + next.height });
    const corner = toScreen(now, box, dotCornerKeepingRatio(fixed, moving, was.width / was.height, spacing, now.zoom));
    const stays = toScreen(now, box, fixed);
    return { ...next, x: Math.min(corner.x, stays.x), y: Math.min(corner.y, stays.y), width: Math.abs(stays.x - corner.x), height: Math.abs(stays.y - corner.y) };
  };
  const onTransformStart = () => {
    holdScreenSized(heldNodes());
  };
  const onTransform = () => {
    const live = new Map<string, Geometry>();
    for (const item of latest.current.items) {
      const node = nodes.current.get(item.id);
      if (!node || !latest.current.selection.includes(item.id)) continue;
      live.set(item.id, nodeGeometry(latest.current.draft?.get(item.id) ?? item, node));
      // What it draws past its box turns and moves with it under the handles (never stretched: a cone keeps its angle).
      const beyond = nodes.current.get(beyondKey(item.id));
      if (beyond) {
        beyond.position(node.position());
        beyond.rotation(node.rotation());
        // What is drawn upright in it (a camera's labels) is turned back by the live turn, not only the committed one.
        for (const upright of beyond.find(`.${UPRIGHT}`)) upright.rotation(-node.rotation());
      }
    }
    setTransforming({ key: latest.current.selection.join('|'), live });
  };

  const onTransformEnd = () => {
    releaseScreenSized();
    setTransforming(null);
    const changes: GeometryChange[] = [];
    for (const item of latest.current.items) {
      const node = nodes.current.get(item.id);
      if (!node || !latest.current.selection.includes(item.id)) continue;
      const g = latest.current.draft?.get(item.id) ?? item;
      const width = handledSize(g.width, node.scaleX(), minSize);
      const height = handledSize(g.height, node.scaleY(), minSize);
      // The node's position is its middle (it is offset by half its size), whatever the handles did.
      changes.push({ id: item.id, x: tidy(node.x() - width / 2), y: tidy(node.y() - height / 2), width, height, rotation: normalisedRotation(node.rotation()) });
      node.scale({ x: 1, y: 1 });
      node.skew({ x: 0, y: 0 });
    }
    commit(changes);
  };

  const fitView = (which: 'all' | 'selection') => {
    const pool = which === 'all' ? latest.current.shown : latest.current.shown.filter((i) => latest.current.selection.includes(i.id));
    // Fitting the selection with nothing selected does nothing.
    if (which === 'selection' && pool.length === 0) return;
    const { limits: range } = latest.current;
    // An item's fit extent counts with its box (a plan's sun path, its circle); a board's items have none.
    onViewportChange(fitViewOf(pool, latest.current.size, range, insetLeft));
  };

  /** Where the keyboard places an item or starts a run: the middle of what is seen (beside the strip, on a plan). */
  const viewMiddle = (): Point => {
    const { viewport: view } = latest.current;
    return insetMiddle ? middleBeside(view, insetLeft) : { x: view.cx, y: view.cy };
  };

  const zoomTo = (zoom: number) => {
    const { viewport: view, size: box, limits: range } = latest.current;
    onViewportChange(zoomAround(view, box, zoom, { x: box.width / 2, y: box.height / 2 }, range));
  };

  const cancelGesture = () => {
    const g = gesture.current;
    gesture.current = null;
    setPanning(false);
    setPreview(null);
    setConnecting(null);
    setTransforming(null);
    setGuides([]);
    // Only a drag that began its own hold lets it go: a pending write's hold is not this gesture's to drop.
    if (g?.kind === 'move' && g.moved) setDraft(null);
    if (g?.kind === 'crop') setCropLive(null);
  };

  /** The lines moving things snap to: the items in view (sections too) that are not themselves moving or carried. */
  const snapTargets = (moving: ReadonlySet<string>): WorldRect[] => {
    const { shown: all, viewport: now, size: box } = latest.current;
    const seen = visibleWorld(now, box);
    return snapTargetItems(all, moving, seen).map(boundsOf);
  };

  /**
   * How far a move has gone and the guides it snaps to; Ctrl (⌘ on a Mac) held turns snapping off. With a scale (6.2a),
   * an axis no item line took snaps to the grid; Alt (`fine`) snaps to its fine step.
   */
  const movement = (g: Extract<Gesture, { kind: 'move' }>, world: Point, off: boolean, fine = false): { dx: number; dy: number; guides: Guide[] } => {
    const dx = tidy(world.x - g.start.x);
    const dy = tidy(world.y - g.start.y);
    if (off || g.lead.length === 0) return { dx, dy, guides: [] };
    // Items that give their own snap points (6.2a: a wall's middle line ends) snap by those, to the grid and to other
    // items' points, never by their box, so a wall on a grid line stays on it. Only when a lead item gives them: a
    // board's move is as it always was.
    if (g.anchors === undefined) {
      const { items: all, viewport: now, size: box } = latest.current;
      const lead = new Set(g.lead);
      const anchored = all.some((item) => lead.has(item.id) && item.snapPoints !== undefined);
      g.anchors = anchored
        ? all
            .filter((item) => lead.has(item.id))
            .flatMap((item) => {
              if (item.snapPoints) return [...item.snapPoints];
              const b = boundsOf(item);
              return [
                { x: b.x, y: b.y },
                { x: b.x + b.width, y: b.y + b.height },
              ];
            })
        : null;
      const seen = visibleWorld(now, box);
      g.anchorTargets = anchored ? runSnapEnds(snapTargetItems(all, new Set(g.origins.keys()), seen)) : [];
    }
    if (g.anchors) {
      const zoom = latest.current.viewport.zoom;
      const moved = snapMoveByPoints(g.anchors, dx, dy, g.anchorTargets ?? [], latest.current.scale?.grid, zoom, fine ? 'fine' : 'magnet', END_SNAP / zoom);
      return { dx: tidy(moved.dx), dy: tidy(moved.dy), guides: [] };
    }
    g.targets ??= snapTargets(new Set(g.origins.keys()));
    const lead = g.lead.flatMap((id) => {
      const o = g.origins.get(id);
      return o ? [boundsOf({ ...o, x: o.x + dx, y: o.y + dy })] : [];
    });
    const zoom = latest.current.viewport.zoom;
    const bounds = unionBounds(lead);
    const snap = snapMove(bounds, dx, dy, g.targets, zoom, off);
    const grid = latest.current.scale?.grid;
    // A board's dots (6.5.7a): the selection's top-left corner onto the nearest dot, on each axis no item line took.
    const dots = latest.current.dotSnap;
    if (!grid && bounds && dots !== null) {
      const pulledToDots = dotMove({ ...bounds, x: bounds.x + snap.dx - dx, y: bounds.y + snap.dy - dy }, snap.guides, dots, zoom);
      return { dx: tidy(snap.dx + pulledToDots.dx), dy: tidy(snap.dy + pulledToDots.dy), guides: snap.guides };
    }
    if (!grid || !bounds) return { dx: tidy(snap.dx), dy: tidy(snap.dy), guides: snap.guides };
    const pulled = gridPull({ ...bounds, x: bounds.x + snap.dx - dx, y: bounds.y + snap.dy - dy }, grid, zoom, fine ? 'fine' : 'magnet');
    const onX = snap.guides.some((guide) => guide.axis === 'x');
    const onY = snap.guides.some((guide) => guide.axis === 'y');
    return { dx: tidy(snap.dx + (onX ? 0 : pulled.dx)), dy: tidy(snap.dy + (onY ? 0 : pulled.dy)), guides: snap.guides };
  };

  /** Where a move by dx, dy puts what it moves, as the host places it when it does (6.2b). */
  const placedBy = (g: Extract<Gesture, { kind: 'move' }>, dx: number, dy: number, snap: GridSnap): ReadonlyMap<string, Geometry> => {
    const moved = new Map([...g.origins].map(([id, o]) => [id, { ...o, x: tidy(o.x + dx), y: tidy(o.y + dy) }]));
    return constrainMove ? constrainMove(moved, snap) : moved;
  };

  /** A point onto the grid on the axes no item line took (6.2a); unchanged without a scale. */
  const gridded = (point: Point, guides: readonly Guide[]): Point => {
    const grid = latest.current.scale?.grid;
    if (!grid) return point;
    const onGrid = snapToGrid(point, grid, latest.current.viewport.zoom, 'magnet');
    return {
      x: guides.some((guide) => guide.axis === 'x' && Math.abs(guide.at - point.x) < 0.01) ? point.x : onGrid.x,
      y: guides.some((guide) => guide.axis === 'y' && Math.abs(guide.at - point.y) < 0.01) ? point.y : onGrid.y,
    };
  };

  /**
   * Where a point-to-point run's next point goes (6.2a): another item's snap point near it, else the grid; Shift holds to
   * 15° steps. A tool that never snaps (6.9: Set scale's clicks) takes the point as it is, Shift still holding its steps.
   */
  const pathPoint = (raw: Point, mods: PathMods, draft: PathDraft | null): Point => {
    const free = tools?.find((each) => each.id === (draft?.tool ?? latest.current.tool))?.snap === false;
    const used: PathMods = free ? { shiftKey: mods.shiftKey, ctrlKey: true, metaKey: false, altKey: false } : mods;
    return nextPoint(raw, used, draft, { ends: runSnapEnds(latest.current.shown), grid: latest.current.scale?.grid, zoom: latest.current.viewport.zoom });
  };

  /** Whether a run has as many points as its tool takes (6.9: Set scale's two), so it ends by itself. */
  const runFull = (run: PathDraft): boolean => {
    const most = tools?.find((each) => each.id === run.tool)?.maxPoints;
    return most !== undefined && run.points.length >= most;
  };

  /** The run ends: its fixed points are the host's to write (one edit), and the tool is Select again unless another was picked. */
  const finishPath = (toSelect = true) => {
    const draft = pathRef.current;
    if (!draft) return;
    setPath(null);
    setPathSaid('');
    const points = runPoints(draft);
    if (points) void latest.current.onPath?.(points, draft.tool);
    if (toSelect) onToolChange('select');
  };

  // Another tool picked mid-run finishes the run as it stands.
  useEffect(() => {
    if (toolEndsRun(pathRef.current, tool)) finishPath(false);
    // finishPath reads the run through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // The canvas going away (a host keys it per view, so a new view is a new canvas; the tile closed; another workspace)
  // ends a run as Escape does: its fixed points go to the host it began with, so they're written into that view.
  useEffect(
    () => () => {
      const draft = pathRef.current;
      pathRef.current = null;
      const points = runPoints(draft);
      if (draft && points) void latest.current.onPath?.(points, draft.tool);
      if (draft) latest.current.onToolChange('select');
    },
    [],
  );

  /** The rectangle a drawing drag makes, its corners snapped to other items' lines unless snapping is off. */
  const drawnRect = (g: Extract<Gesture, { kind: 'draw' }>, world: Point, off: boolean): { rect: WorldRect; guides: Guide[] } => {
    if (off) return { rect: rectFromCorners(g.start, world), guides: [] };
    g.targets ??= snapTargets(new Set());
    const zoom = latest.current.viewport.zoom;
    const a = snapPoint(g.start, g.targets, zoom);
    const b = snapPoint(world, g.targets, zoom);
    const ga = gridded(a.point, a.guides);
    const gb = gridded(b.point, b.guides);
    return { rect: rectFromCorners({ x: tidy(ga.x), y: tidy(ga.y) }, { x: tidy(gb.x), y: tidy(gb.y) }), guides: mergeGuides([...a.guides, ...b.guides]) };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget && !(event.target instanceof HTMLCanvasElement)) return;
    if (event.button === 2) return;
    frame.current?.focus({ preventScroll: true });
    const screen = local(event);
    // The handles are Konva's: it resizes and rotates, and tells us when it is done.
    const hit = stage.current?.getIntersection(screen);
    const handle = hit?.findAncestor('Transformer') ? hit.name().split(' ')[0] : undefined;
    // Ctrl (⌘ on a Mac) held as a handle's drag starts crops (6.5.7b), when the host crops and one picture is picked by
    // itself. Decided once, here: Konva never begins the resize, as a cancelled press sends it no mouse events.
    if (handle !== undefined && onCrop && event.button === 0 && (isMac() ? event.metaKey : event.ctrlKey) && (HANDLE_ANCHORS as readonly string[]).includes(handle) && latest.current.tool === 'select') {
      const { selection: picked, shown: all, viewport: now } = latest.current;
      const item = soleCropItem(picked, all);
      if (item?.crop) {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        // As a move does: a crop's write on its way from before never lets go of this one's hold.
        generation.current += 1;
        gesture.current = { kind: 'crop', id: item.id, anchor: handle, start: worldOf(screen), screen, origin: geometryOf(item), crop: item.crop, min: Math.max(minSize, CROP_MIN_PIXELS / now.zoom), moved: false };
        return;
      }
    }
    if (hit?.findAncestor('Transformer')) return;
    if (event.button === 1 || space.current || latest.current.tool === 'hand') {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { kind: 'pan', last: screen };
      setPanning(true);
      return;
    }
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const world = worldOf(screen);
    const { shown: all, pickPlain: plain, pickSections: sections, selection: picked, tool: current, resolved: lines, viewport: now } = latest.current;
    const spec = tools?.find((each) => each.id === current);
    // A point-to-point tool (6.2a): the first click starts a run, each one after ends a segment and starts the next.
    if (spec?.pointToPoint && isHostTool(current)) {
      const run = pathRef.current;
      const at = pathPoint(world, event, run);
      const press = { time: event.timeStamp, x: screen.x, y: screen.y };
      const next = run ? runClick(run, at, now.zoom, press) : runStart(current, at, at, press);
      // A double-click's second press adds nothing, however far it jittered, and finishes the run; the dblclick that
      // follows it then finds no run and does nothing.
      if (next === 'double') {
        doubleFinished.current = press.time;
        finishPath();
      } else if (next !== run) {
        setPath(next);
        if (runFull(next)) finishPath();
      }
      return;
    }
    if (current === 'connector') {
      // Drag from an item (or empty space) to an item (or empty space): the first end snaps as the second does. A section is no end.
      const start = snapEnd(boxesOf(plain), world, now.zoom);
      gesture.current = { kind: 'connect', id: null, fixed: start.end, moving: 'to', screen, moved: false, quick: null, quickSide: null };
      return;
    }
    // A selected connector's ends are taken first: they sit over the items they join.
    const only = picked.length === 1 ? lines.find((r) => r.link.id === picked[0]) : undefined;
    if (only && current === 'select') {
      const ends = [
        { moving: 'from' as const, at: only.path.points[0] },
        { moving: 'to' as const, at: only.path.points[only.path.points.length - 1] },
      ];
      for (const end of ends) {
        const there = end.at ? toScreen(now, latest.current.size, end.at) : null;
        if (there && Math.hypot(there.x - screen.x, there.y - screen.y) <= END_GRAB) {
          gesture.current = { kind: 'connect', id: only.link.id, fixed: end.moving === 'from' ? only.link.to : only.link.from, moving: end.moving, screen, moved: false, quick: null, quickSide: null };
          return;
        }
      }
    }
    if (isPlaceTool(current) || isHostTool(current)) {
      gesture.current = { kind: 'draw', tool: current, start: world, screen, targets: null, moved: false };
      return;
    }
    // The topmost item; else a connector near the pointer; else a section, but only by its name or its edge band, so a
    // click on its empty middle starts a marquee and what is inside stays easy to pick.
    const item = topmostAt(plain, world, now.zoom);
    const line = item ? undefined : [...lines].reverse().find((r) => linkHit(r, world, now.zoom));
    const top = item ?? (line ? undefined : topmostSectionAt(sections, world, now.zoom));
    if (top) {
      if (event.shiftKey) {
        // Shift adds or removes; a removed item isn't dragged.
        const next = picked.includes(top.id) ? picked.filter((id) => id !== top.id) : [...picked, top.id];
        onSelectionChange(next);
        if (!next.includes(top.id)) return;
        gesture.current = { kind: 'move', start: world, screen, origins: movingWith(next, all), lead: next, targets: null, moved: false, collapseTo: null };
        return;
      }
      const inSelection = picked.includes(top.id);
      const ids = inSelection ? [...picked] : [top.id];
      if (!inSelection) onSelectionChange(ids);
      gesture.current = {
        kind: 'move',
        start: world,
        screen,
        origins: movingWith(ids, all),
        lead: ids,
        targets: null,
        moved: false,
        // A click on one of several selected, without a drag, selects just that one.
        collapseTo: inSelection && picked.length > 1 ? top.id : null,
      };
      return;
    }
    if (line) {
      onSelectionChange(event.shiftKey ? (picked.includes(line.link.id) ? picked.filter((id) => id !== line.link.id) : [...picked, line.link.id]) : [line.link.id]);
      return;
    }
    if (!event.shiftKey) onSelectionChange([]);
    gesture.current = { kind: 'marquee', start: world, screen, base: event.shiftKey ? [...picked] : [], moved: false };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const screen = local(event);
    const world = worldOf(screen);
    pointer.current = screen;
    const run = pathRef.current;
    if (run) setPath({ ...run, cursor: pathPoint(world, event, run) });
    const g = gesture.current;
    if (!g) {
      onHover?.(world);
      return;
    }
    if (g.kind === 'pan') {
      onViewportChange(panBy(latest.current.viewport, screen.x - g.last.x, screen.y - g.last.y));
      g.last = screen;
      return;
    }
    if (!g.moved && Math.hypot(screen.x - g.screen.x, screen.y - g.screen.y) < DRAG_THRESHOLD) return;
    if (!g.moved && g.kind === 'move') generation.current += 1;
    g.moved = true;
    if (g.kind === 'crop') {
      // Not onto the dots or other items' lines: a crop follows the pointer over the picture.
      const made = cropDrag(g.origin, g.crop, g.anchor, { x: world.x - g.start.x, y: world.y - g.start.y }, { min: g.min, keepRatio: event.shiftKey });
      setCropLive({ id: g.id, ...made, active: true });
      return;
    }
    if (g.kind === 'connect') {
      const snap = snapEnd(boxesOf(latest.current.itemsShown), world, latest.current.viewport.zoom, isAttached(g.fixed) ? g.fixed.item : null);
      setConnecting({ id: g.id, from: g.moving === 'to' ? g.fixed : snap.end, to: g.moving === 'to' ? snap.end : g.fixed, mark: snap.mark });
      return;
    }
    const off = event.ctrlKey || event.metaKey;
    if (g.kind === 'move') {
      const { dx, dy, guides: aligned } = movement(g, world, off, event.altKey);
      setGuides(aligned);
      setDraft(placedBy(g, dx, dy, off ? 'off' : event.altKey ? 'fine' : 'magnet'));
    } else if (g.kind === 'draw') {
      const made = drawnRect(g, world, off);
      setGuides(made.guides);
      setPreview({ kind: 'draw', rect: made.rect });
    } else {
      setPreview({ kind: g.kind, rect: rectFromCorners(g.start, world) });
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    setPanning(false);
    setGuides([]);
    if (!g || g.kind === 'pan') return;
    const world = worldOf(local(event));
    if (g.kind === 'crop') {
      if (!g.moved) return;
      // One write for the box and the crop together; the drawing holds them until it lands.
      const made = cropDrag(g.origin, g.crop, g.anchor, { x: world.x - g.start.x, y: world.y - g.start.y }, { min: g.min, keepRatio: event.shiftKey });
      generation.current += 1;
      const mine = generation.current;
      setCropLive({ id: g.id, ...made, active: false });
      void Promise.resolve(onCrop?.(g.id, made.geometry, made.crop)).finally(() => {
        if (generation.current === mine) setCropLive(null);
      });
      return;
    }
    if (g.kind === 'connect') {
      setConnecting(null);
      if (!g.moved) {
        // A press on a "+" handle without a drag makes the connected copy; any other press does nothing.
        if (g.quick !== null && g.quickSide !== null) {
          onQuickCreate?.(g.quick, g.quickSide);
          return;
        }
        // A press on a selected connector's end that doesn't drag is an ordinary click there: the item or connector under
        // it is picked, or nothing is.
        if (g.id !== null) {
          const { pickPlain: plain, resolved: lines, viewport: now } = latest.current;
          const top = topmostAt(plain, world, now.zoom);
          const line = [...lines].reverse().find((r) => linkHit(r, world, now.zoom));
          onSelectionChange(top ? [top.id] : line ? [line.link.id] : []);
        }
        return;
      }
      const snap = snapEnd(boxesOf(latest.current.itemsShown), world, latest.current.viewport.zoom, isAttached(g.fixed) ? g.fixed.item : null);
      void onConnect?.({ id: g.id, from: g.moving === 'to' ? g.fixed : snap.end, to: g.moving === 'to' ? snap.end : g.fixed });
      if (g.id === null) onToolChange('select');
      return;
    }
    const off = event.ctrlKey || event.metaKey;
    if (g.kind === 'move') {
      if (!g.moved) {
        if (g.collapseTo) onSelectionChange([g.collapseTo]);
        return;
      }
      const { dx, dy } = movement(g, world, off, event.altKey);
      commit([...placedBy(g, dx, dy, off ? 'off' : event.altKey ? 'fine' : 'magnet')].map(([id, o]) => ({ id, ...o })));
    } else if (g.kind === 'marquee') {
      setPreview(null);
      if (!g.moved) return;
      const box = rectFromCorners(g.start, world);
      const touched = [
        ...latest.current.resolved.filter((r) => pathTouchesRect(r.path, box)).map((r) => r.link.id),
        // A section is picked by a marquee only when it holds the whole of it: one drawn inside a section picks what is inside.
        ...marqueePicks(latest.current.shown, box),
      ];
      onSelectionChange([...new Set([...g.base, ...touched])]);
    } else {
      setPreview(null);
      const box = g.moved ? drawnRect(g, world, off).rect : rectFromCorners(g.start, world);
      // Only a click (under 3 px) places the standard rectangle; any drag draws what was dragged, at least 8 a side.
      const made = onCreate(
        g.moved
          ? { x: tidy(box.x), y: tidy(box.y), width: tidy(Math.max(MIN_SIZE, box.width)), height: tidy(Math.max(MIN_SIZE, box.height)), rotation: 0 }
          : placedAt(g.start, isPlaceTool(g.tool) ? g.tool : 'rect', tools?.find((each) => each.id === g.tool)?.size),
        g.tool,
        'pointer',
      );
      // A host that placed nothing there says so and keeps its tool (6.2b review: a Door tool pressed over no wall).
      if (made !== false) onToolChange('select');
    }
  };

  // The menu stays inside the canvas, whichever way it was opened.
  const openMenu = (screen: Point, worldPoint = worldOf(screen)) => {
    const { size: box } = latest.current;
    // The menu moves up by its own measured height when it would run off the bottom (CanvasMenu).
    setMenu({ at: { x: Math.max(0, Math.min(screen.x, box.width - MENU_WIDTH)), y: Math.max(0, Math.min(screen.y, box.height - 40)) }, world: worldPoint });
  };

  const closeMenu = useCallback(() => {
    setMenu(null);
    frame.current?.focus({ preventScroll: true });
  }, []);

  const runCommand = (command: CanvasCommand) => {
    // A paste from the menu lands where the menu was opened.
    onCommand(command.kind === 'paste' && command.at === null && menu ? { kind: 'paste', at: menu.world } : command);
    // Copy and cut from the menu mark the system clipboard too (no copy event comes from a click, so by the clipboard API).
    if (command.kind === 'copy' || command.kind === 'cut') onSystemCopy?.(null, null);
  };

  /** The menu's Select contents: what the picked sections hold becomes the selection. */
  const selectContents = () => {
    const { shown: all, selection: picked } = latest.current;
    const inside = new Set<string>();
    for (const item of all) {
      if (!item.section || !picked.includes(item.id)) continue;
      for (const id of sectionContents(item, all)) inside.add(id);
    }
    if (inside.size > 0) onSelectionChange([...inside]);
  };

  const cycle = (direction: 1 | -1) => {
    // Sections draw first, then the connectors, then the items: Tab goes back to front like the rest.
    const ids = pickOrder(latest.current.sectionsShown, latest.current.resolved.map((r) => r.link.id), latest.current.itemsShown);
    if (ids.length === 0) return;
    const picked = ids.map((id, i) => (latest.current.selection.includes(id) ? i : -1)).filter((i) => i >= 0);
    const from = direction === 1 ? Math.max(...picked) : Math.min(...picked);
    const next = ids[(from + direction + ids.length) % ids.length];
    if (next === undefined) return;
    onSelectionChange([next]);
    // An item out of view is brought into it.
    const item = latest.current.shown.find((i) => i.id === next);
    const line = latest.current.resolved.find((r) => r.link.id === next);
    const { viewport: now, size: box } = latest.current;
    const b = item ? boundsOf(item) : line ? pathBoundsOf(line) : null;
    if (b && !rectsMeet(b, visibleWorld(now, box))) {
      onViewportChange(centreOn(now, { x: b.x + b.width / 2, y: b.y + b.height / 2 }));
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keys pressed on the buttons inside (zoom, minimap, the menu) are theirs.
    if (event.target !== event.currentTarget) return;
    const mac = isMac();
    const modifiers = event.metaKey || event.ctrlKey || event.altKey;
    const picked = latest.current.selection;
    // A run in progress (6.2a) takes typed lengths, Enter, Escape and the arrows (its direction) first.
    // Backspace and Delete are always the run's: they take its last point off, and never reach the delete command.
    const run = pathRef.current;
    const ran = run ? runKey(run, event, (text) => (latest.current.scale ? latest.current.scale.parse(text) : Number(text.replace(',', '.')))) : null;
    if (ran) {
      event.preventDefault();
      if (ran.kind === 'finish') finishPath();
      else if (ran.kind === 'refused') setPathSaid(latest.current.scale?.refusal?.(ran.typed) ?? t('canvas.path.refused', { typed: ran.typed }));
      else if (ran.kind === 'taken') {
        setPath(ran.run);
        setPathSaid(t('canvas.path.taken', { length: latest.current.scale ? latest.current.scale.format(ran.length) : String(tidy(ran.length)) }));
        if (runFull(ran.run)) finishPath();
      } else {
        setPath(ran.run);
        // A run dropped by taking its only point off has nothing left to say.
        if (ran.run === null) setPathSaid('');
      }
      return;
    }
    if (event.key === ' ' && !modifiers) {
      event.preventDefault();
      space.current = true;
      setSpaceHeld(true);
      return;
    }
    // ⌘⌥ + an arrow (Ctrl+Shift on Windows): a connected copy of the one selected item on that side.
    const quickSide = quickSideFor(event, mac);
    if (quickSide && picked.length === 1) {
      const only = latest.current.items.find((i) => i.id === picked[0]);
      if (only?.quick && onQuickCreate) {
        event.preventDefault();
        if (!event.repeat) onQuickCreate(only.id, quickSide);
        return;
      }
    }
    // F6, the standard key for the next pane: Tab here walks the items, so this is how a keyboard reaches the fields
    // that edit the selection (S5.1). The host's properties take Shift+F6 to come back.
    if (paneKey(event) === 'next' && picked.length > 0 && onNextPane?.()) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Tab' && !modifiers && picked.length > 0) {
      event.preventDefault();
      cycle(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      // A crop drag under way is cancelled, the picture as it was and still picked, so it can be tried again (6.5.7b).
      if (gesture.current?.kind === 'crop') {
        cancelGesture();
        return;
      }
      cancelGesture();
      onSelectionChange([]);
      if (latest.current.tool !== 'select') onToolChange('select');
      return;
    }
    if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && !modifiers) {
      event.preventDefault();
      const { shown: all, viewport: view, size: box } = latest.current;
      const bounds = unionBounds(all.filter((i) => picked.includes(i.id)).map(boundsOf));
      const centre = bounds ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } : { x: view.cx, y: view.cy };
      const screen = bounds ? { x: (centre.x - view.cx) * view.zoom + box.width / 2, y: (centre.y - view.cy) * view.zoom + box.height / 2 } : { x: box.width / 2, y: box.height / 2 };
      openMenu(screen, centre);
      return;
    }
    if (isCommand(event, mac) && event.key.toLowerCase() === 'a' && !event.shiftKey) {
      event.preventDefault();
      onSelectionChange(pickOrder(latest.current.sectionsShown, latest.current.resolved.map((r) => r.link.id), latest.current.itemsShown));
      return;
    }
    // The layout keys (5.3) need a selection to act on: with none, they are the page's again.
    const arrange = arrangeForKey(event, mac);
    if (arrange && picked.length > 0) {
      event.preventDefault();
      if (!event.repeat) onCommand(arrange);
      return;
    }
    const command = commandForKey(event, mac, pointer.current ? worldOf(pointer.current) : null);
    // Paste is left to the browser first: its paste event carries the system clipboard (a picture, an address), which the
    // host may take (onPasteData); if not, the paste event pastes the items copied inside the app. A webview that fires
    // no paste event on a plain focused element (WebKit) gets the in-app paste a moment after the key instead. One paste
    // per key press, and none for a held key.
    if (command?.kind === 'paste') {
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      const step = pasteStep();
      if (step === 'event') return;
      const at = pointer.current ? worldOf(pointer.current) : null;
      if (step === 'now') {
        // No paste event has ever come in this webview: paste the items now. (If one does come, the flag below drops it.)
        holdFallen(canPasteRef.current);
        onCommand({ kind: 'paste', at });
        return;
      }
      const turn = ++pasteTurn.current;
      pasteArmed.current = turn;
      pasteFallen.current = false;
      window.setTimeout(() => {
        if (pasteArmed.current !== turn) return;
        pasteArmed.current = 0;
        waitFoundNoEvent();
        // Only a fallback that pasted something may drop a late event.
        holdFallen(canPasteRef.current);
        onCommand({ kind: 'paste', at });
      }, PASTE_WAIT);
      return;
    }
    // Copy and cut set the in-app clip at once, whether or not the webview fires its copy event, and let that event
    // through to mark the system clipboard.
    if ((command?.kind === 'copy' || command?.kind === 'cut') && picked.length > 0) {
      if (event.repeat && command.kind === 'cut') {
        event.preventDefault();
        return;
      }
      onCommand(command);
      onSystemCopy?.(null, null);
      return;
    }
    if (command) {
      event.preventDefault();
      // A held key would delete or duplicate again and again.
      if (event.repeat && (command.kind === 'delete' || command.kind === 'duplicate' || command.kind === 'cut')) return;
      if (picked.length > 0) onCommand(command);
      return;
    }
    const zoomKey = zoomShortcut(event);
    if (zoomKey) {
      event.preventDefault();
      if (zoomKey === 'actual') zoomTo(1);
      else fitView(zoomKey);
      return;
    }
    const step = zoomStepFor(event);
    if (step !== 0) {
      event.preventDefault();
      zoomTo(latest.current.viewport.zoom * (step === 1 ? ZOOM_STEP : 1 / ZOOM_STEP));
      return;
    }
    if (!modifiers) {
      const arrow = nudgeFor(event.key, event.shiftKey);
      if (arrow) {
        event.preventDefault();
        if (picked.length > 0) {
          // One group per key press.
          void onNudge([...picked], arrow.x, arrow.y);
        } else {
          const by = event.shiftKey ? ARROW_PAN_LONG : ARROW_PAN;
          onViewportChange(panBy(latest.current.viewport, -arrow.x * by, -arrow.y * by));
        }
        return;
      }
      const pointTool = tools?.find((each) => each.id === latest.current.tool);
      if (event.key === 'Enter' && pointTool?.pointToPoint && isHostTool(pointTool.id)) {
        // From the keyboard: a run starts at the middle of the view; typed lengths and the arrows draw it.
        event.preventDefault();
        setPath(runStart(pointTool.id, pathPoint(viewMiddle(), NO_MODS, null), null));
        setPathSaid(t('canvas.path.started'));
        return;
      }
      const placing = latest.current.tool;
      if (event.key === 'Enter' && (isPlaceTool(placing) || isHostTool(placing))) {
        event.preventDefault();
        const made = onCreate(placedAt(viewMiddle(), isPlaceTool(placing) ? placing : 'rect', pointTool?.size), placing, 'key');
        if (made !== false) onToolChange('select');
        return;
      }
      // Enter on one selected video or link card opens it.
      if (event.key === 'Enter' && onOpen && picked.length === 1) {
        const only = latest.current.items.find((i) => i.id === picked[0]);
        if (only?.openable) {
          event.preventDefault();
          onOpen(only.id);
          return;
        }
      }
      // Enter on one selected text or sticky item edits it in place.
      if (event.key === 'Enter' && onEdit && picked.length === 1) {
        const only = latest.current.items.find((i) => i.id === picked[0]);
        if (!only && latest.current.resolved.some((r) => r.link.id === picked[0])) {
          event.preventDefault();
          onEdit(picked[0] as string);
          return;
        }
        if (only?.editable) {
          event.preventDefault();
          onEdit(only.id);
          return;
        }
      }
      // The host's own keys come before the tool letters (6.2b: F and Shift+F flip a door).
      if (onKey?.(event)) {
        event.preventDefault();
        return;
      }
      const next = tools ? hostToolForKey(event, tools) : toolForKey(event);
      if (next) {
        event.preventDefault();
        onToolChange(next);
      }
    }
  };

  const cursor = panning ? 'grabbing' : spaceHeld || tool === 'hand' ? 'grab' : tool === 'connector' || isHostTool(tool) ? 'crosshair' : isPlaceTool(tool) ? (tool === 'text' ? 'text' : 'crosshair') : 'default';
  // The item being typed into, or a connector's label (its patch, as wide as the words need and no less than 120).
  const editingLine = editing ? resolved.find((r) => r.link.id === editing) : undefined;
  const editingBox = editing ? shown.find((i) => i.id === editing) : undefined;
  // A section's name is typed on its tab, above its corner, not over the whole section.
  const editingTab = editingBox ? tabRect(editingBox) : null;
  const editingItem: CanvasItem | undefined = editing
    ? (editingBox && editingTab
        ? { ...editingBox, ...editingTab, width: Math.max(editingTab.width, EDITING_NAME_WIDTH), rotation: 0 }
        : editingBox) ??
      (editingLine?.patch ? { id: editingLine.link.id, label: editingLine.link.label, ...editingLine.patch, rotation: 0, editable: true } : undefined)
    : undefined;
  // The dots' drawing (6.5.7a): the same function until the view, the size, the spacing or the ink changes, so their
  // layer is drawn again only then, never on a drag's pointer moves. In the pixel ratio the layer's own canvas uses.
  const dotInk = dotGrid?.ink ?? '';
  const drawDots = useCallback(
    (context: Konva.Context, shape: Konva.Shape) => {
      const pixels = shape.getLayer()?.getCanvas().getPixelRatio() ?? 1;
      const { columns, rows } = dotsInView({ cx: viewport.cx, cy: viewport.cy, zoom: viewport.zoom }, size, dotStep);
      context.beginPath();
      for (const column of columns) {
        const across = dotBox(column, pixels);
        for (const row of rows) {
          const down = dotBox(row, pixels);
          context.rect(across.at, down.at, across.side, down.side);
        }
      }
      context.setAttr('fillStyle', dotInk);
      context.fill();
    },
    [viewport.cx, viewport.cy, viewport.zoom, size, dotStep, dotInk],
  );
  const percent = Math.round(view.zoom * 100);
  // A real scale (6.2a): the grid in view, the scale bar's round length, and the run being drawn with its next segment.
  const grid = scale ? gridLines(view, size, scale.grid) : [];
  const bar = scale ? scaleBarLength(view.zoom, scale.rounds) : 0;
  const barLabel = scale ? scale.label(bar) : '';
  const runSpec = path ? tools?.find((each) => each.id === path.tool) : undefined;
  const runLast = path?.points.at(-1);
  const typedLength = path && path.typed !== '' ? (scale ? scale.parse(path.typed) : Number(path.typed)) : null;
  const runNext =
    path && runLast
      ? typedLength !== null && Number.isFinite(typedLength) && typedLength > 0
        ? pointAlong(runLast, pathAngle(path), typedLength)
        : path.cursor && (path.cursor.x !== runLast.x || path.cursor.y !== runLast.y)
          ? path.cursor
          : null
      : null;
  const segmentLength = runLast && runNext ? Math.hypot(runNext.x - runLast.x, runNext.y - runLast.y) : 0;
  const lengthAt = runLast && (runNext || path?.typed) ? toScreen(view, size, runNext ? { x: (runLast.x + runNext.x) / 2, y: (runLast.y + runNext.y) / 2 } : runLast) : null;
  const runWidth = runSpec?.pathWidth;
  // One item that can be copied with a connector selected, at rest: its four "+" handles show.
  const quickItem =
    tool === 'select' && selection.length === 1 && !editing && !draft && !connecting && !liveBoxes && onQuickCreate
      ? shown.find((item) => item.id === selection[0] && item.quick === true)
      : undefined;
  const live =
    selection.length === 0
      ? ''
      : selection.length === 1
        ? t('canvas.selectedAt', {
            label: items.find((i) => i.id === selection[0])?.label ?? links.find((l) => l.id === selection[0])?.label ?? '',
            // A locked item (a preview, an underlay) is never picked, so it isn't counted either (6.2b review).
            n: [...links, ...pickable(items)].findIndex((i) => i.id === selection[0]) + 1,
            total: links.length + pickable(items).length,
          })
        : tn('canvas.itemsSelected', selection.length);
  const data = useMemo(() => JSON.stringify(items.map(({ id, x, y, width, height, rotation }) => ({ id, x, y, width, height, rotation }))), [items]);
  const chosen = useMemo(() => JSON.stringify(selection), [selection]);
  // The snap guides showing right now, as plain data for the end-to-end tests.
  const guideData = useMemo(() => JSON.stringify(guides.map((g) => ({ axis: g.axis, at: tidy(g.at), from: tidy(g.from), to: tidy(g.to) }))), [guides]);
  // The connectors' paths, as plain data for the end-to-end tests (the canvas is pixels).
  const lineData = useMemo(
    () => JSON.stringify(resolved.map((r) => ({ id: r.link.id, kind: r.path.kind, points: r.path.points.map((p) => ({ x: tidy(p.x), y: tidy(p.y) })) }))),
    [resolved],
  );

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- an application region: it takes the canvas's own keys and pointer
    <div
      ref={frame}
      role="application"
      aria-label={label}
      aria-describedby={describedBy}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the canvas is one focus stop, as the crop editor is
      tabIndex={0}
      data-canvas=""
      data-zoom={view.zoom}
      data-cx={view.cx}
      data-cy={view.cy}
      // What is drawn, as plain data: the canvas itself is pixels, so the end-to-end tests read the board from here.
      data-items={data}
      data-selection={chosen}
      data-links={lineData}
      data-guides={guideData}
      data-tool={tool}
      // Whether the handles round the selection offer the rotate handle (6.6 review): none while nothing is selected.
      data-turnable={handleIds.length > 0 ? String(turnable) : undefined}
      data-path={path ? JSON.stringify(path.points) : undefined}
      style={{ cursor, ...(fixedColours ? { background: fixedColours.paper, outlineColor: fixedColours.ink } : {}) }}
      className="relative h-full min-h-60 w-full touch-none overflow-hidden bg-surface select-none focus-visible:-outline-offset-4"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelGesture}
      onPointerLeave={() => {
        pointer.current = null;
        onHover?.(null);
      }}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        // A double-click finishes a run (6.2a); once its second press has finished it, the double-click does nothing more.
        if (pathRef.current) {
          finishPath();
          return;
        }
        if (doubleFinished.current !== null && event.timeStamp - doubleFinished.current <= DOUBLE_PRESS_MS) {
          doubleFinished.current = null;
          return;
        }
        if ((!onEdit && !onOpen) || (event.target !== event.currentTarget && !(event.target instanceof HTMLCanvasElement))) return;
        const at = worldOf(local(event));
        const { itemsShown: plain, pickSections: sections, viewport: now } = latest.current;
        // A locked item is never picked, by a double-click either.
        const top = itemAt(plain, at, now.zoom);
        if (top?.editable) onEdit?.(top.id);
        else if (top?.openable) onOpen?.(top.id);
        else if (!top) {
          // A connector's label is typed in place; a section's name is typed where it is picked (its tab or its edge).
          const line = [...latest.current.resolved].reverse().find((r) => linkHit(r, at, now.zoom));
          if (line) onEdit?.(line.link.id);
          else {
            const section = topmostSectionAt(sections, at, now.zoom);
            if (section) onEdit?.(section.id);
          }
        }
      }}
      onCopy={(event) => {
        if (event.target !== event.currentTarget || selection.length === 0) return;
        if (onSystemCopy?.(event.clipboardData, event.nativeEvent) !== false) event.preventDefault();
      }}
      onCut={(event) => {
        if (event.target !== event.currentTarget || selection.length === 0) return;
        if (onSystemCopy?.(event.clipboardData, event.nativeEvent) !== false) event.preventDefault();
      }}
      onPaste={(event) => {
        // Pasting into the text editor over the canvas is the editor's.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        // An event comes in this webview: the key never needs to wait or paste on its own again.
        pasteEventSeen();
        pasteArmed.current = 0;
        // The key's own fallback already pasted: this late event must not paste again.
        if (pasteFallen.current) {
          pasteFallen.current = false;
          return;
        }
        // Stops the storyboard's own paste listener on the document (a picture pasted here is for the board).
        event.stopPropagation();
        const at = pointer.current ? worldOf(pointer.current) : null;
        if (onPasteData?.(event.clipboardData, at)) return;
        onCommand({ kind: 'paste', at });
      }}
      onKeyUp={(event) => {
        // The key press is over: a paste event from somewhere else is its own.
        if (event.key.toLowerCase() === 'v') holdFallen(false);
        if (event.key === ' ') {
          space.current = false;
          setSpaceHeld(false);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          space.current = false;
          setSpaceHeld(false);
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        // The menu key's own contextmenu event (no right button) is handled by its keydown: it would reopen the menu
        // at the top left.
        if (event.button !== 2 && !event.ctrlKey) return;
        const screen = local(event);
        const there = worldOf(screen);
        const top = menuPickAt(latest.current.itemsShown, latest.current.sectionsShown, there, latest.current.viewport.zoom);
        if (top && !latest.current.selection.includes(top.id)) onSelectionChange([top.id]);
        openMenu(screen);
      }}
    >
      <p id={describedBy} className="sr-only">
        {t('canvas.keys')}
      </p>
      <p role="status" className="sr-only">
        {pathSaid !== '' ? pathSaid : announcement !== '' ? announcement : live}
      </p>
      <Stage ref={stage} width={size.width} height={size.height} listening>
        {dotsShown && (
          // A board's dot grid (6.5.7a), on a layer of its own under the items, in screen pixels: one shape drawn from
          // the dots in view each frame, never a node per dot, and never picked. Only while it is on: off, the stage is
          // as it always was.
          <Layer listening={false}>
            <Shape listening={false} sceneFunc={drawDots} />
          </Layer>
        )}
        <Layer x={size.width / 2 - view.cx * view.zoom} y={size.height / 2 - view.cy * view.zoom} scaleX={view.zoom} scaleY={view.zoom}>
          {grid.length > 0 && (
            <Shape
              listening={false}
              sceneFunc={(context) => {
                // World lines, a hairline at any zoom: light every step, stronger every major step.
                const world = visibleWorld(view, size);
                for (const strong of [false, true]) {
                  context.beginPath();
                  for (const line of grid) {
                    if (line.strong !== strong) continue;
                    if (line.axis === 'x') {
                      context.moveTo(line.at, world.y);
                      context.lineTo(line.at, world.y + world.height);
                    } else {
                      context.moveTo(world.x, line.at);
                      context.lineTo(world.x + world.width, line.at);
                    }
                  }
                  context.setAttr('globalAlpha', strong ? GRID_STRONG : GRID_LIGHT);
                  context.setAttr('strokeStyle', colours.ink);
                  context.setAttr('lineWidth', 1 / view.zoom);
                  context.stroke();
                }
              }}
            />
          )}
          <ItemNodes items={drawnSections} colours={colours} zoom={drawZoom} liveZoom={view.zoom} ratio={ratio} away={awayFrom(drawnSections)} hidden={mounted.hidden} centre={{ x: view.cx, y: view.cy }} register={register} onDrawn={sectionsDrawn} />
          {resolved.map((r) => (
            <LinkShape
              key={r.link.id}
              resolved={r}
              colours={colours}
              selected={pickedSet.has(r.link.id)}
              hideText={editing === r.link.id}
              handles={selection.length === 1 && selection[0] === r.link.id && tool === 'select'}
              zoom={pickedSet.has(r.link.id) ? view.zoom : 1}
              ink={linkInk?.get(r.link.id)}
            />
          ))}
          <ItemNodes items={drawnPlain} colours={colours} zoom={drawZoom} liveZoom={view.zoom} ratio={ratio} away={awayFrom(drawnPlain)} hidden={mounted.hidden} centre={{ x: view.cx, y: view.cy }} register={register} onDrawn={plainDrawn} />
          {drawing && <LinkShape resolved={drawing} colours={colours} selected={false} hideText handles={false} zoom={view.zoom} draft />}
          {connecting?.mark && <Circle x={connecting.mark.x} y={connecting.mark.y} radius={6 / view.zoom} stroke={colours.ink} strokeWidth={1.5} strokeScaleEnabled={false} fill={colours.paper} listening={false} />}
          {path && path.points.length > 1 && (
            <Line
              points={path.points.flatMap((p) => [p.x, p.y])}
              stroke={colours.ink}
              strokeWidth={runWidth ?? 1.5}
              strokeScaleEnabled={runWidth !== undefined}
              lineCap="square"
              lineJoin="miter"
              listening={false}
            />
          )}
          {runLast && runNext && (
            <Line
              points={[runLast.x, runLast.y, runNext.x, runNext.y]}
              stroke={colours.ink}
              strokeWidth={runWidth ?? 1.5}
              strokeScaleEnabled={runWidth !== undefined}
              lineCap="square"
              opacity={0.5}
              listening={false}
            />
          )}
          {path?.points.map((p, i) => (
            <Circle key={i} x={p.x} y={p.y} radius={3 / view.zoom} fill={colours.paper} stroke={colours.ink} strokeWidth={1.5} strokeScaleEnabled={false} listening={false} />
          ))}
          {preview && (
            <Rect
              x={preview.rect.x}
              y={preview.rect.y}
              width={preview.rect.width}
              height={preview.rect.height}
              stroke={colours.ink}
              strokeWidth={1.5}
              strokeScaleEnabled={false}
              dash={preview.kind === 'marquee' ? [4, 3] : []}
              listening={false}
            />
          )}
          {guides.map((guide) => (
            <Line
              key={`${guide.axis}${String(guide.at)}`}
              points={guide.axis === 'x' ? [guide.at, guide.from, guide.at, guide.to] : [guide.from, guide.at, guide.to, guide.at]}
              stroke={colours.ink}
              strokeWidth={1}
              strokeScaleEnabled={false}
              dash={[4, 3]}
              listening={false}
            />
          ))}
          <Transformer
            ref={transformer}
            flipEnabled={false}
            // Shift keeps the proportions (Konva's own rule when this is off), and snaps a turn to 15 degrees.
            keepRatio={mixed || locked}
            enabledAnchors={moveOnly ? [] : cropOne ? ALL_ANCHORS : mixed || locked ? CORNERS : endsOnly ? END_ANCHORS : ALL_ANCHORS}
            ignoreStroke
            anchorSize={8}
            anchorCornerRadius={0}
            anchorFill={colours.ink}
            anchorStroke={colours.paper}
            anchorStrokeWidth={1}
            borderStroke={colours.ink}
            borderStrokeWidth={1.5}
            rotateAnchorOffset={24}
            rotateEnabled={turnable}
            rotationSnaps={shift ? ROTATION_SNAPS : []}
            rotationSnapTolerance={shift ? 7.5 : 0}
            // Only a side the gesture shrinks below the least size is refused: a thin item (a plan's 5 cm flag, thinner than
            // the least on screen up close) still turns and stretches along its length (6.5 review).
            // A proportional corner drag lands on the dots first (6.5.7a), then the same least-size rule holds.
            boundBoxFunc={(was, asked) => {
              // A picture's middle handle (6.5.7b) keeps its proportions: the other side follows about its middle.
              const sided = cropOne ? sideKeepingRatio(was, asked, transformer.current?.getActiveAnchor() ?? null) : asked;
              const next = dotSnap !== null ? keptRatioBox(was, sided) : sided;
              return shrunkBelow(was.width, next.width, minSize * view.zoom) || shrunkBelow(was.height, next.height, minSize * view.zoom) ? was : next;
            }}
            // Snap to the dots (6.5.7a): the handle being dragged lands on the nearest dot on the axes it moves, within the
            // snap distance (a proportional corner in boundBoxFunc instead). Only for items upright on the board (a turned
            // one's handles run off the dots' lines), never the rotate handle. Left unset without dot snapping, so a plan
            // and a board with snap off resize exactly as before.
            {...(dotSnap !== null ? { anchorDragBoundFunc: dotHandleBound } : {})}
            onTransformStart={onTransformStart}
            onTransform={onTransform}
            onTransformEnd={onTransformEnd}
          />
        </Layer>
      </Stage>
      {scale && <Rulers view={view} size={size} scale={scale} colours={colours} />}
      {lengthAt && (
        // The segment's length as it is drawn, or what is being typed for it (6.2a).
        <div
          aria-hidden="true"
          data-path-length={path?.typed !== '' ? (path?.typed ?? '') : scale ? scale.format(segmentLength) : String(tidy(segmentLength))}
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+10px)] border-[1.5px] px-1.5 py-0.5 font-mono text-[11px] leading-none whitespace-nowrap"
          style={{ left: lengthAt.x, top: lengthAt.y, background: colours.paper, color: colours.ink, borderColor: colours.ink }}
        >
          {path?.typed !== '' ? `${path?.typed ?? ''}▏` : scale ? scale.format(segmentLength) : String(tidy(segmentLength))}
        </div>
      )}
      {(canvasView || trackpad || dotGrid || (scale && scaleUnits)) && (
        // One row just above the zoom, clear of the left ruler as it is, so the zoom's box stays as wide as it was and
        // nothing more covers the middle of the canvas (the zoom's box is 30 px high, 8 px off the foot, and this row sits
        // 4 px over it).
        <div className={cx('absolute bottom-[42px] flex items-stretch gap-1', !scale && 'left-2')} style={scale ? { left: RULER_SIZE + 8 } : undefined}>
          {/* m | ft (Kevin, Nov 18) first in this row, right above the scale bar it changes. Never inside the zoom's box:
              there it widened the box over the plan, and a drag meant for an item landed on it (planLights' zoomed-out flag). */}
          {scale && scaleUnits && <ScaleUnits value={scaleUnits.value} onChange={scaleUnits.onChange} button={BUTTON} pressed={PRESSED_IN_BOX} />}
          {canvasView && (
            // Paper or Dark (6.5.1): two pressed-or-not buttons, each reachable by Tab, the one in use an ink fill. Its
            // 1.5 px rule and 2 px of surface round the buttons, as the tool strip's (6.5.2 round 2): the pressed one's ink
            // fill stays framed where the canvas is that colour (a Paper canvas in the dark theme, whose ink is paper).
            <div role="group" aria-label={t('canvas.view.label')} title={t('canvas.view.hint')} data-canvas-view={canvasView.value} className="flex items-center border-[1.5px] border-text bg-surface p-0.5">
              {(['paper', 'dark'] as const).map((choice) => {
                const on = canvasView.value === choice;
                return (
                  <button
                    key={choice}
                    type="button"
                    aria-pressed={on}
                    title={t('canvas.view.hint')}
                    className={cx(BUTTON, on ? PRESSED_IN_BOX : 'text-text hover:bg-surface-raised')}
                    onClick={() => {
                      canvasView.onChange(choice);
                    }}
                  >
                    {choice === 'paper' ? t('canvas.view.paper') : t('canvas.view.dark')}
                  </button>
                );
              })}
            </div>
          )}
          {trackpad && (
            // Trackpad mode (6.5.3), the same switch as Settings → App's, in a box of its own framed as Paper and Dark's:
            // on is an ink fill, as every selection.
            <div data-trackpad-mode={trackpad.value ? 'on' : 'off'} className="flex items-center border-[1.5px] border-text bg-surface p-0.5">
              <button
                type="button"
                role="switch"
                aria-checked={trackpad.value}
                aria-label={t('canvas.trackpad.label')}
                title={t('canvas.trackpad.hint')}
                className={cx(BUTTON, trackpad.value ? PRESSED_IN_BOX : 'text-text hover:bg-surface-raised')}
                onClick={() => {
                  trackpad.onChange(!trackpad.value);
                }}
              >
                {t('canvas.trackpad.short')}
              </button>
            </div>
          )}
          {dotGrid && (
            // The dot grid (6.5.7a), boards only: Grid, its spacing while it shows (so it is known, not guessed), and Snap
            // to grid, which acts only while the grid shows and is disabled meanwhile. Framed and pressed as the rest.
            <div data-dot-grid={dotsShown ? 'on' : 'off'} data-dot-spacing={dotsShown ? String(dotStep) : undefined} className="flex items-center border-[1.5px] border-text bg-surface p-0.5">
              <button
                type="button"
                role="switch"
                aria-checked={dotsShown}
                aria-label={t('canvas.grid.label')}
                title={t('canvas.grid.hint')}
                className={cx(BUTTON, dotsShown ? PRESSED_IN_BOX : 'text-text hover:bg-surface-raised')}
                onClick={() => {
                  dotGrid.onChange({ on: !dotsShown });
                }}
              >
                {t('canvas.grid.short')}
              </button>
              {dotsShown && (
                <span className="flex h-7 items-center px-1.5 font-mono text-[11px] text-text" title={t('canvas.grid.spacing', { spacing: dotSpacingLabel(dotStep) })}>
                  <span className="sr-only">{t('canvas.grid.spacing', { spacing: dotSpacingLabel(dotStep) })}</span>
                  <span aria-hidden="true">{dotSpacingLabel(dotStep)}</span>
                </span>
              )}
              <button
                type="button"
                role="switch"
                // Shown as it acts: off while the grid is off, the choice kept for when the grid is back.
                aria-checked={dotsShown && dotGrid.snap}
                aria-label={t('canvas.gridSnap.label')}
                title={dotsShown ? t('canvas.gridSnap.hint') : t('canvas.gridSnap.needsGrid')}
                disabled={!dotsShown}
                className={cx(BUTTON, dotsShown && dotGrid.snap ? PRESSED_IN_BOX : 'text-text enabled:hover:bg-surface-raised disabled:text-text-muted')}
                onClick={() => {
                  dotGrid.onChange({ snap: !dotGrid.snap });
                }}
              >
                {t('canvas.gridSnap.short')}
              </button>
            </div>
          )}
        </div>
      )}
      {/* Clear of the left ruler when there is one. */}
      <div className={cx('absolute bottom-2 flex items-center border border-text bg-surface', !scale && 'left-2')} style={scale ? { left: RULER_SIZE + 8 } : undefined}>
        <button type="button" aria-label={t('canvas.zoomOut')} className={ZOOM_BUTTON} onClick={() => { zoomTo(view.zoom / ZOOM_STEP); }}>
          −
        </button>
        {scale ? (
          // With a real scale (6.2a), the zoom's label is the scale bar: a round length and a bar that long on screen.
          <button type="button" data-scale-bar={barLabel} aria-label={t('canvas.zoomResetScale', { length: barLabel })} className={cx(ZOOM_BUTTON, 'min-w-14 gap-1.5 font-mono normal-case')} onClick={() => { zoomTo(1); }}>
            <span aria-hidden="true" className="block h-1.5 border-x-[1.5px] border-b-[1.5px] border-text" style={{ width: bar * view.zoom }} />
            {barLabel}
          </button>
        ) : (
          <button type="button" aria-label={t('canvas.zoomReset', { percent })} className={cx(ZOOM_BUTTON, 'min-w-14 font-mono')} onClick={() => { zoomTo(1); }}>
            {percent}%
          </button>
        )}
        <button type="button" aria-label={t('canvas.zoomIn')} className={ZOOM_BUTTON} onClick={() => { zoomTo(view.zoom * ZOOM_STEP); }}>
          +
        </button>
        <button type="button" className={ZOOM_BUTTON} onClick={() => { fitView('all'); }}>
          {t('canvas.fitAll')}
        </button>
      </div>
      <div className="absolute right-2 bottom-2 flex flex-col items-end gap-1">
        {minimap && (
          <Minimap
            items={shown}
            view={view}
            size={size}
            onCentre={(centre) => {
              onViewportChange(centreOn(view, centre));
            }}
          />
        )}
        <button
          type="button"
          aria-pressed={minimap}
          // Selection is an ink fill; the text on it is the inverse, never two text colours at once.
          className={cx(BUTTON, 'border border-text', minimap ? 'bg-text font-bold text-text-inverse focus-visible:outline-text-inverse' : 'bg-surface text-text hover:bg-surface-raised')}
          onClick={() => { setMinimap((on) => !on); }}
        >
          {t('canvas.minimap')}
        </button>
      </div>
      {quickItem &&
        SIDES.map((side) => {
          // Just outside the side, along its (turned) normal; the rotate handle sits further out than these.
          const middle = toScreen(view, size, sideMidpoint(quickItem, side));
          const normal = sideNormal(quickItem, side);
          return (
            <button
              key={side}
              type="button"
              tabIndex={-1}
              data-quick-side={side}
              aria-label={QUICK_LABEL[side]()}
              className="absolute z-10 flex items-center justify-center border border-text bg-surface font-mono text-[10px] leading-none text-text hover:bg-surface-raised"
              style={{ left: middle.x + normal.x * QUICK_OFFSET - QUICK_SIZE / 2, top: middle.y + normal.y * QUICK_OFFSET - QUICK_SIZE / 2, width: QUICK_SIZE, height: QUICK_SIZE }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                frame.current?.focus({ preventScroll: true });
                frame.current?.setPointerCapture(event.pointerId);
                gesture.current = { kind: 'connect', id: null, fixed: { item: quickItem.id, side }, moving: 'to', screen: local(event), moved: false, quick: quickItem.id, quickSide: side };
              }}
            >
              +
            </button>
          );
        })}
      {editingItem && renderEditor && (
        <div
          data-canvas-editor=""
          style={{
            position: 'absolute',
            left: (editingItem.x - view.cx) * view.zoom + size.width / 2,
            top: (editingItem.y - view.cy) * view.zoom + size.height / 2,
            width: editingItem.width * view.zoom,
            height: editingItem.height * view.zoom,
            transform: `rotate(${String(editingItem.rotation)}deg)`,
            transformOrigin: 'center',
          }}
        >
          {renderEditor(editingItem, view.zoom)}
        </div>
      )}
      {menu && (
        <CanvasMenu
          at={menu.at}
          hasSelection={selection.length > 0}
          items={selection.filter((id) => items.some((item) => item.id === id)).length}
          hasSection={selection.some((id) => shown.some((item) => item.id === id && item.section))}
          canvasHeight={size.height}
          canPaste={canPaste}
          mac={isMac()}
          {...(menuActions ? { extras: menuActions(selection) } : {})}
          onCommand={runCommand}
          onSelectContents={selectContents}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
