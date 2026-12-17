// Scrolling regions: marks which edges have more content (`data-more` = start | end | both) so the
// CSS (.hud-scroll in hud.css) fades that edge. A region never cuts a row off without showing it scrolls.
import { useEffect, useRef } from 'preact/hooks';

/** Writes `data-more` on `el` from its scroll position. */
export function markScrollEdges(el: HTMLElement): void {
  const start = el.scrollTop > 1;
  const end = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  const more = start && end ? 'both' : start ? 'start' : end ? 'end' : '';
  if (el.dataset.more !== more) el.dataset.more = more;
}

/** Starts tracking `el`'s edges on scroll, resize and content changes; returns the stop function. */
export function trackScrollEdges(el: HTMLElement): () => void {
  const update = () => markScrollEdges(el);
  const sizes = new ResizeObserver(update);
  const watchChildren = () => {
    sizes.disconnect();
    sizes.observe(el);
    for (const c of el.children) sizes.observe(c);
  };
  const content = new MutationObserver(() => {
    watchChildren();
    update();
  });
  watchChildren();
  content.observe(el, { childList: true, subtree: true, characterData: true });
  el.addEventListener('scroll', update, { passive: true });
  update();
  return () => {
    sizes.disconnect();
    content.disconnect();
    el.removeEventListener('scroll', update);
  };
}

/** Callback ref for a scrolling region (works for regions that mount later, too). */
export function useScrollEdges(): (el: HTMLElement | null) => void {
  const stop = useRef<(() => void) | null>(null);
  const ref = useRef((el: HTMLElement | null) => {
    stop.current?.();
    stop.current = el ? trackScrollEdges(el) : null;
  });
  useEffect(() => () => stop.current?.(), []);
  return ref.current;
}
