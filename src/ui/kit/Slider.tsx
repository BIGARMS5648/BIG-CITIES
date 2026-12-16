import type { HTMLAttributes } from 'preact';
import { useRef } from 'preact/hooks';
import { cx, cssVars } from './cx';
import { playHover, playUi } from './sound';
import { ratioToValue, sliderKeyValue, snapValue, valueToRatio } from './logic';
import { formatNumber } from '../../content/i18n';

export interface SliderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'class' | 'className' | 'onInput'> {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Text shown for the value (right of the track) and exposed as aria-valuetext. */
  format?: (value: number) => string;
  /** Number of tick marks to draw along the track (evenly spaced, ends included). */
  ticks?: number;
  /** Hide the numeric readout. */
  hideValue?: boolean;
  'data-state'?: 'hover' | 'focus' | 'pressed';
  disabled?: boolean;
  class?: string;
}

export function Slider({ value, onChange, min = 0, max = 100, step = 1, format = formatNumber, ticks, hideValue, disabled, class: cls, 'aria-label': ariaLabel, 'aria-labelledby': labelledBy, ...rest }: SliderProps) {
  const track = useRef<HTMLDivElement>(null);
  const lastTick = useRef(0);
  const ratio = valueToRatio(value, min, max);
  const text = format(value);

  const commit = (next: number) => {
    if (next === value) return;
    const now = performance.now();
    if (now - lastTick.current > 45) {
      lastTick.current = now;
      playUi('tick');
    }
    onChange(next);
  };

  const fromPointer = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    commit(ratioToValue((clientX - r.left) / r.width, min, max, step));
  };

  return (
    <div
      {...rest}
      class={cx('bc-slider', disabled && 'is-disabled', cls)}
      onPointerEnter={(e) => {
        if (!disabled && e.pointerType === 'mouse') playHover();
      }}
    >
      <div
        class="bc-slider__hit"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={snapValue(value, min, max, step)}
        aria-valuetext={text}
        aria-disabled={disabled || undefined}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          (e.currentTarget as HTMLElement).dataset.drag = '1';
          fromPointer(e.clientX);
        }}
        onPointerMove={(e) => {
          if ((e.currentTarget as HTMLElement).dataset.drag) fromPointer(e.clientX);
        }}
        onPointerUp={(e) => {
          delete (e.currentTarget as HTMLElement).dataset.drag;
        }}
        onPointerCancel={(e) => {
          delete (e.currentTarget as HTMLElement).dataset.drag;
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          const next = sliderKeyValue(e.key, e.shiftKey, value, min, max, step);
          if (next == null) return;
          e.preventDefault();
          commit(next);
        }}
      >
        <div class="bc-slider__track" ref={track}>
          <div class="bc-slider__rail" aria-hidden="true" />
          <div class="bc-slider__fill" aria-hidden="true" style={cssVars({ '--r': ratio })} />
          {ticks != null && ticks > 1 && (
            <div class="bc-slider__ticks" aria-hidden="true">
              {Array.from({ length: ticks }, (_, i) => (
                <span key={i} class="bc-slider__tick" style={cssVars({ '--p': i / (ticks - 1) })} />
              ))}
            </div>
          )}
          <div class="bc-slider__knob" aria-hidden="true" style={cssVars({ '--r': ratio })} />
        </div>
      </div>
      {!hideValue && (
        <span class="bc-slider__value" aria-hidden="true">
          {text}
        </span>
      )}
    </div>
  );
}
