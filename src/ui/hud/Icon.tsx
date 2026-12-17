import { cx, cssVars } from '../kit/cx';
import { iconUrl } from '../kit/assets';

/** A shipped icon (white PNG) tinted with the text colour. Decorative: the text next to it carries the meaning. */
export function Icon({ path, class: cls }: { path: string; class?: string }) {
  return <span class={cx('bc-icon', cls)} aria-hidden="true" style={cssVars({ '--icon': iconUrl(path) })} />;
}
