import { useEffect, useState } from 'preact/hooks';
import { cssVars } from '../kit/cx';
import { BudgetPanel } from '../panels/Budget';
import { MilestonesPanel } from '../panels/Milestones';
import { useUi } from '../state';
import { BuildMenu } from './BuildMenu';
import { Celebration } from './Celebration';
import { Demand } from './Demand';
import { Feed } from './Feed';
import { Inspector } from './Inspector';
import { Toolbar } from './Toolbar';
import { TopBar } from './TopBar';

/** Width of a side column (docked panels, demand, feed), in UI units. */
export const SIDE_W = 432;
/** Width of the bottom block (tool row + build bar): seven item cards. */
export const BAR_W = 784;
/** Outer margin and column gap, in UI units (as --hud-pad). */
const PAD = 16;

/**
 * Wide when a side column fits on each side of the centred bottom block; then the block is centred
 * in the viewport. Otherwise it is centred in the space right of the left column. Depends on the
 * viewport and the UI size only, so nothing moves when a panel opens or closes.
 */
export function isWideLayout(viewportW: number, uiScale: number): boolean {
  return viewportW >= (BAR_W + 2 * (SIDE_W + PAD) + 2 * PAD) * uiScale;
}

function useViewportWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

/**
 * The in-game HUD. A three-row grid: top bar; a middle row with the left column (demand, or a docked
 * budget/goals panel), a free centre and the right column (news feed, or the inspector); the bottom
 * row with the tool row and the build bar. The left column runs down to the bottom margin; the right
 * one does too when the layout is wide (see isWideLayout). Docked panels never cover the build bar,
 * and the centre of the screen stays clear.
 */
export function Hud() {
  const { game, ui } = useUi();
  const dock = ui.dock.value;
  const inspect = game.inspect.value;
  const celebrate = game.celebration.value;
  const close = () => (ui.dock.value = null);
  const wide = isWideLayout(useViewportWidth(), game.settings.value.uiScale);
  return (
    <div class={`hud-grid ${wide ? 'is-wide' : 'is-narrow'}`} style={cssVars({ '--hud-side': SIDE_W, '--hud-bar': BAR_W })}>
      <TopBar />
      <div class="hud-left">{dock === 'budget' ? <BudgetPanel onClose={close} /> : dock === 'goals' ? <MilestonesPanel onClose={close} /> : <Demand />}</div>
      <div class="hud-centre">{celebrate != null && <Celebration n={celebrate} />}</div>
      <div class="hud-right">{inspect ? <Inspector view={inspect} /> : <Feed />}</div>
      <div class="hud-bottom">
        <Toolbar />
        <BuildMenu />
      </div>
    </div>
  );
}
