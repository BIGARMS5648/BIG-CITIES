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

/**
 * The in-game HUD. A three-row grid: top bar; a middle row with the left column (demand, or a docked
 * budget/goals panel), a free centre and the right column (news feed, or the inspector); the bottom
 * row with the tool row and the build bar. Docked panels live in the middle row, so they never cover
 * the build bar, and the centre of the screen stays clear.
 */
export function Hud() {
  const { game, ui } = useUi();
  const dock = ui.dock.value;
  const inspect = game.inspect.value;
  const celebrate = game.celebration.value;
  const close = () => (ui.dock.value = null);
  return (
    <div class="hud-grid">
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
