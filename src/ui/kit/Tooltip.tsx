import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cx } from './cx';
import { placeTooltip, type TooltipSide } from './logic';

export interface TooltipProps {
  title?: ComponentChildren;
  /** Body lines, one paragraph each. */
  lines?: readonly ComponentChildren[];
  /** Cost line, e.g. "₵120 per tile". */
  cost?: ComponentChildren;
  /** Keyboard shortcut shown as a chip. */
  shortcut?: string;
  /** Delay before showing on hover, ms (keyboard focus shows at once). */
  delay?: number;
  /** Shows the tip without interaction (gallery). */
  forceOpen?: boolean;
  class?: string;
  /** The element the tip describes. */
  children: ComponentChildren;
}

const GAP = 10;
const MARGIN = 8;

export function Tooltip({ title, lines, cost, shortcut, delay = 350, forceOpen, class: cls, children }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number; side: TooltipSide } | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const id = useId();
  const shown = open || !!forceOpen;

  const show = (wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), wait);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!shown) return;
    const bump = () => setTick((n) => n + 1);
    window.addEventListener('scroll', bump, true);
    window.addEventListener('resize', bump);
    return () => {
      window.removeEventListener('scroll', bump, true);
      window.removeEventListener('resize', bump);
    };
  }, [shown]);

  useLayoutEffect(() => {
    if (!shown || !anchor.current || !tip.current) {
      setPos(null);
      return;
    }
    const a = anchor.current.getBoundingClientRect();
    const t = tip.current.getBoundingClientRect();
    setPos(placeTooltip({ x: a.left, y: a.top, width: a.width, height: a.height }, { width: t.width, height: t.height }, { width: window.innerWidth, height: window.innerHeight }, GAP, MARGIN));
  }, [shown, title, cost, shortcut, lines, tick]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <span
      class={cx('bc-tipanchor', cls)}
      ref={anchor}
      aria-describedby={shown ? id : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') show(delay);
      }}
      onPointerLeave={hide}
      onPointerDown={hide}
      onFocusIn={() => show(0)}
      onFocusOut={hide}
    >
      {children}
      {shown &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            ref={tip}
            class={cx('bc-tooltip', pos && `bc-tooltip--${pos.side}`)}
            style={{ left: `${pos?.x ?? 0}px`, top: `${pos?.y ?? 0}px`, visibility: pos ? 'visible' : 'hidden' }}
          >
            <span class="bc-tooltip__art" aria-hidden="true" />
            <div class="bc-tooltip__content">
              {(title != null || shortcut) && (
                <div class="bc-tooltip__head">
                  {title != null && <strong class="bc-tooltip__title">{title}</strong>}
                  {shortcut && <kbd class="bc-tooltip__chip">{shortcut}</kbd>}
                </div>
              )}
              {lines?.map((line, i) => (
                <p key={i} class="bc-tooltip__line">
                  {line}
                </p>
              ))}
              {cost != null && <p class="bc-tooltip__cost">{cost}</p>}
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
}
