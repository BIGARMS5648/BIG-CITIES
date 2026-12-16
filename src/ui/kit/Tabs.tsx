import type { ComponentChildren, HTMLAttributes } from 'preact';
import { useId, useRef } from 'preact/hooks';
import { cx } from './cx';
import { playHover, playUi } from './sound';
import { nextTabIndex } from './logic';

export interface TabDef {
  id: string;
  label: ComponentChildren;
  disabled?: boolean;
}

export interface TabsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'class' | 'className'> {
  tabs: readonly TabDef[];
  value: string;
  onChange: (id: string) => void;
  /** Accessible name of the tab list. */
  'aria-label'?: string;
  class?: string;
  /** Content of the selected tab's panel. */
  children?: ComponentChildren;
}

export function Tabs({ tabs, value, onChange, class: cls, children, 'aria-label': ariaLabel, ...rest }: TabsProps) {
  const list = useRef<HTMLDivElement>(null);
  const uid = useId();
  const current = Math.max(0, tabs.findIndex((t) => t.id === value));
  const select = (i: number, focus: boolean) => {
    const tab = tabs[i];
    if (!tab || tab.disabled) return;
    if (tab.id !== value) {
      playUi('click');
      onChange(tab.id);
    }
    if (focus) (list.current?.querySelectorAll<HTMLElement>('[role=tab]')[i])?.focus();
  };
  return (
    <div {...rest} class={cx('bc-tabs', cls)}>
      <div class="bc-tabs__list" role="tablist" aria-label={ariaLabel} ref={list}>
        {tabs.map((tab, i) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${uid}-tab-${tab.id}`}
            aria-selected={tab.id === value}
            aria-controls={tab.id === value ? `${uid}-panel` : undefined}
            tabIndex={i === current ? 0 : -1}
            disabled={tab.disabled}
            class={cx('bc-tab', tab.id === value && 'is-selected')}
            onPointerEnter={(e) => {
              if (!tab.disabled && tab.id !== value && e.pointerType === 'mouse') playHover();
            }}
            onClick={() => select(i, false)}
            onKeyDown={(e) => {
              const next = nextTabIndex(e.key, i, tabs.map((t) => !!t.disabled));
              if (next == null) return;
              e.preventDefault();
              select(next, true);
            }}
          >
            <span class="bc-tab__art" aria-hidden="true" />
            <span class="bc-tab__label">{tab.label}</span>
          </button>
        ))}
      </div>
      <div class="bc-tabs__panel" role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${value}`}>
        {children}
      </div>
    </div>
  );
}
