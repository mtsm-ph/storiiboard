import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { cx } from './cx';
import { useScrollLane } from './scrollLane';
import { keepBrowserMenuOut } from './menuKey';
import { placePanel, swallowRestOfGesture, type PanelPlace } from './menuPlace';

// A button that opens a panel of commands: the Layout menu, the project menu and the project switcher. It's a
// disclosure (aria-expanded on the button), not an ARIA menu, so Tab moves through the commands as through any
// buttons. Escape or a press outside closes it, and focus goes back to the button; a press outside does nothing else.

interface MenuProps {
  /** The button's content. Its text is the button's name. */
  label: ReactNode;
  /** Which edge of the button the panel lines up with; right for menus at the window's right edge. */
  align?: 'left' | 'right';
  buttonClassName?: string;
  /** The button's tooltip: its whole text where a narrow row cuts it short. */
  buttonTitle?: string;
  /** Added to the menu's own box (the button's and the panel's), so a row can let it shrink (min-w-0). */
  className?: string;
  /** Added to the panel's box. A width here replaces the default (w-64). */
  panelClassName?: string;
  /** The panel takes its button's width (the project switcher, as wide as the sidebar). */
  matchButton?: boolean;
  /**
   * For a menu inside a box that scrolls (a tile's title bar): every panel is placed in window coordinates by its
   * button, and anything that moves this one's button (a scroll) closes it, as a colour panel's does. A resize closes
   * every menu.
   */
  floating?: boolean;
  /** The commands. `close` shuts the panel and returns focus to the button; call it from event handlers. */
  children: (close: () => void) => ReactNode;
}

/** The status bar's height from the kit's token, which a panel never covers. */
function statusBarHeight(): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sb-statusbar'));
  return Number.isFinite(value) ? value : 24;
}

/** Whether a panel's style already holds this place. */
function samePlace(style: CSSProperties | undefined, at: PanelPlace): boolean {
  if (style?.position !== 'fixed') return false;
  const keys = ['top', 'bottom', 'left', 'width', 'maxHeight'] as const;
  return keys.every((key) => style[key] === at[key]);
}

export function Menu({
  label,
  align = 'left',
  buttonClassName,
  buttonTitle,
  className,
  panelClassName,
  matchButton = false,
  floating = false,
  children,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  // The button's box as the panel opens; the panel is placed from it and its own size before it is painted.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [place, setPlace] = useState<CSSProperties | undefined>(undefined);
  const panelId = useId();
  const triggerId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useScrollLane(panel);
  // By id rather than a ref: close is handed to the commands while they render.
  const focusTrigger = () => document.getElementById(triggerId)?.focus();

  // Measured once it is in the page, before the first paint, so it never shows anywhere but where it fits; and again
  // whenever the panel's size changes (a font arriving, a row that appears), so it keeps fitting.
  useLayoutEffect(() => {
    const element = panel.current;
    if (!open || !anchor || !element) return;
    const placeNow = () => {
      const frame = element.offsetHeight - element.clientHeight;
      const at = placePanel({
        button: anchor,
        panel: { width: element.offsetWidth, height: element.scrollHeight + frame },
        align,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        statusBar: statusBarHeight(),
        matchButton,
      });
      // The same place again would only redraw, and a redraw that resizes nothing settles the observer.
      setPlace((was) => (samePlace(was, at) ? was : { position: 'fixed', ...at }));
    };
    placeNow();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(placeNow);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [open, anchor, align, matchButton]);

  // Once placed (and each time it moves), the command holding focus stays in sight: a panel capped by the room it has
  // scrolls, and the focus may have landed before the cap did.
  useEffect(() => {
    const active = document.activeElement;
    if (!open || !(active instanceof HTMLElement) || !panel.current?.contains(active) || active === panel.current) return;
    active.scrollIntoView({ block: 'nearest' });
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    // Focus the first command that works; failing that the first still to come, which reads out its phase.
    const panel = rootRef.current?.querySelector<HTMLElement>(`#${CSS.escape(panelId)}`);
    // A panel can name where focus starts (the choice in force, in a list of choices).
    (
      panel?.querySelector<HTMLElement>('[data-menu-start]') ??
      panel?.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])') ??
      panel?.querySelector<HTMLElement>('button:not(:disabled)') ??
      panel
    )?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape in a window of the app's (Export, opened from the menu with ⌘E) is that window's.
      if (event.key !== 'Escape' || (event.target instanceof Element && event.target.closest('dialog[open]'))) return;
      event.stopPropagation();
      setOpen(false);
      focusTrigger();
    };
    // Focus gone elsewhere (a shortcut the menu shows opened History, or a window) closes it, leaving focus there.
    const onFocusIn = (event: FocusEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    // A panel stays where its button was, so anything that moves the button closes it: a resize for every menu (a
    // scroll can't reach the page under the layer), a scroll inside the box a floating one sits in. Focus inside the
    // panel goes back to the button rather than to the page as the panel leaves.
    const onMoved = () => {
      const hadFocus = panel?.contains(document.activeElement) ?? false;
      setOpen(false);
      if (hadFocus) focusTrigger();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('resize', onMoved);
    if (floating) window.addEventListener('scroll', onMoved, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('scroll', onMoved, true);
      window.removeEventListener('resize', onMoved);
    };
    // focusTrigger only reads triggerId, which never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, panelId, floating]);

  const close = () => {
    setOpen(false);
    focusTrigger();
  };

  return (
    <div ref={rootRef} className={cx('relative flex h-full', className)}>
      <button
        id={triggerId}
        type="button"
        title={buttonTitle}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setAnchor(box);
          // Where it starts, to be measured: placed for good before it is painted (above).
          setPlace({ position: 'fixed', top: box.bottom, left: Math.max(0, box.left), ...(matchButton ? { width: box.width } : {}) });
          setOpen((value) => !value);
        }}
        // Above the layer while open, so a press on it closes the menu as a menu bar's title does.
        className={cx(buttonClassName, open && 'relative z-50')}
      >
        {label}
      </button>
      {open && (
        // As a desktop app's menus do: while the panel is open, a clear layer lies over the whole window under it, so
        // a press outside the panel only closes the menu and never also acts on what is beneath, and nothing beneath
        // is a target (axe's target-size once caught a tile's button half under a panel). Hidden from assistive tech
        // and never focused: the keyboard closes the menu with Escape or by leaving it.
        <div
          aria-hidden="true"
          data-menu-layer=""
          className="fixed inset-0 z-[49]"
          onPointerDown={(event) => {
            // No focus moves to the window on the way (it goes back to the button), and nothing the menu sits in (a
            // tile's title bar that drags, a canvas) takes the press as its own; nor does the rest of the gesture, the
            // click or a right button's menu, land on what is beneath once the layer is gone.
            event.preventDefault();
            event.stopPropagation();
            swallowRestOfGesture(event.pointerId);
            close();
          }}
          onContextMenu={keepBrowserMenuOut}
        />
      )}
      {open && (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- only keeps the browser's menu out; the commands are the controls
        <div
          ref={panel}
          id={panelId}
          tabIndex={-1}
          // The menu key on a focused command opens no browser menu over the app's.
          onContextMenu={keepBrowserMenuOut}
          // In window coordinates, as the layer is: it lies over the layer, which takes every press around it (and
          // axe weighs a target against what overlaps it only within one kind, fixed or not). Its height is capped by
          // the room it has (placePanel), so a long list (Open tile) scrolls rather than covering the status bar.
          style={place}
          className={cx(
            'fixed z-50 overflow-y-auto border border-border-top bg-surface focus-visible:outline-offset-0',
            // A width of the caller's own replaces the default rather than fighting it in the stylesheet's order.
            !matchButton && !/(^|\s)w-/.test(panelClassName ?? '') && 'w-64',
            panelClassName,
          )}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

export const menuItemClass =
  // Muted text never sits on oatmeal (DESIGN.md), so only commands that work light up on hover.
  'sb-label flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left enabled:hover:bg-surface-raised disabled:text-text-muted';

/**
 * A command whose phase hasn't come. It stays focusable (aria-disabled rather than disabled), so keyboard and
 * screen-reader users find it and hear when it arrives.
 */
export function ComingItem({ label, phase }: { label: string; phase: string }) {
  return (
    <button type="button" aria-disabled="true" className={cx(menuItemClass, 'cursor-default text-text-muted enabled:hover:bg-transparent')}>
      {label}
      <span className="ml-auto">{phase}</span>
    </button>
  );
}

/** A keyboard shortcut as a menu shows it: the Mac's symbols there, Ctrl+ elsewhere, and the aria-keyshortcuts value. */
export interface Shortcut {
  label: string;
  aria: string;
}

/** ⌘⇧S on a Mac, Ctrl+Shift+S elsewhere. `key` as printed on the keycap. */
export function commandShortcut(key: string, { shift = false, mac }: { shift?: boolean; mac: boolean }): Shortcut {
  return mac
    ? { label: `⌘${shift ? '⇧' : ''}${key}`, aria: `Meta+${shift ? 'Shift+' : ''}${key}` }
    : { label: `Ctrl+${shift ? 'Shift+' : ''}${key}`, aria: `Control+${shift ? 'Shift+' : ''}${key}` };
}

/**
 * A labelled group of commands (polish A): most-used groups first, at most four to a menu, and anything that undoes or
 * deletes in a group of its own at the bottom. A 1.5px rule above each group but the first is the separator.
 */
export function MenuGroup({ label, children }: { label?: string; children: ReactNode }) {
  const labelId = useId();
  // Only a labelled group is a group to assistive tech: a bare "grouping" says nothing. The last item's own rule gives
  // way to the next group's 1.5px one.
  return (
    <div
      {...(label ? { role: 'group', 'aria-labelledby': labelId } : {})}
      className="border-t-[1.5px] border-text first:border-t-0 [&>button:last-child]:border-b-0"
    >
      {label && (
        <p id={labelId} className="sb-label px-3 pt-2.5 pb-1 text-text-muted">
          {label}
        </p>
      )}
      {children}
    </div>
  );
}

interface MenuItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  /** Shown at the right, in mono, and given to assistive tech as aria-keyshortcuts. */
  shortcut?: Shortcut | undefined;
  /** A key shown at the right that isn't this item's own (` acts on the tile holding focus): seen, not announced. */
  hint?: string;
}

/** One command. A command that opens a window of the app's own ends its name with "…", as the kit's menus do. */
export function MenuItem({ shortcut, hint, children, className, ...rest }: MenuItemProps) {
  const keysId = useId();
  // The shortcut is read as the item's description, which screen readers announce more often than aria-keyshortcuts.
  return (
    <button
      type="button"
      className={cx(menuItemClass, className)}
      {...(shortcut ? { 'aria-keyshortcuts': shortcut.aria, 'aria-describedby': keysId } : {})}
      {...rest}
    >
      <span className="min-w-0 truncate">{children}</span>
      {shortcut && (
        // Mono like every technical value, at the label's size, not uppercased: a shortcut reads as it's typed.
        // Hidden from the name, so the item is called what it does; aria-describedby still reads it as the description.
        <kbd id={keysId} aria-hidden="true" className="ml-auto shrink-0 pl-3 font-mono text-[10px] tracking-normal normal-case">
          {shortcut.label}
        </kbd>
      )}
      {hint !== undefined && (
        <kbd aria-hidden="true" className="ml-auto shrink-0 pl-3 font-mono text-[12px] font-bold">
          {hint}
        </kbd>
      )}
    </button>
  );
}
