import type { ComponentChildren, HTMLAttributes } from 'preact';
import { cx } from './cx';

export type PanelTone = 'blue' | 'green' | 'yellow' | 'red' | 'grey';

export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title' | 'class' | 'className'> {
  /** A title turns the panel into a framed window with a coloured title strip. */
  title?: ComponentChildren;
  tone?: PanelTone;
  class?: string;
  /** Extra element drawn at the right end of the title strip (e.g. a close button). */
  titleAction?: ComponentChildren;
  /** Id for the title element, so a dialog can reference it with aria-labelledby. */
  titleId?: string;
  children?: ComponentChildren;
}

export function Panel({ title, tone = 'blue', class: cls, titleAction, titleId, children, ...rest }: PanelProps) {
  const titled = title != null;
  return (
    <section {...rest} class={cx('bc-panel', titled && 'bc-panel--titled', titled && `bc-tone-${tone}`, cls)}>
      {titled && (
        <header class="bc-panel__head">
          <span class="bc-panel__headart" aria-hidden="true" />
          <h2 class="bc-panel__title" id={titleId}>
            {title}
          </h2>
          {titleAction}
        </header>
      )}
      <div class="bc-panel__body">{children}</div>
    </section>
  );
}
