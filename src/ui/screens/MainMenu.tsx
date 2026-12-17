import { t } from '../../content/i18n';
import { Button } from '../kit/Button';
import { Panel } from '../kit/Panel';
import { openModal, useUi } from '../state';

/** Title screen over the scenery: logo, then continue / new game / load / settings / credits. */
export function MainMenu() {
  const { game, ui } = useUi();
  const canContinue = game.canContinue.value;
  return (
    <div class="hud-screen hud-screen--menu" data-widget="menu">
      <div class="hud-menu">
        <header class="hud-logo">
          <h1 class="hud-logo__title k-display">{t('menu.logo')}</h1>
          <p class="hud-logo__tag">{t('menu.tagline')}</p>
        </header>
        <Panel class="hud-menu__panel">
          <nav class="hud-menu__buttons">
            {canContinue && (
              <Button size="lg" variant="primary" icon="ui/extra/icon-play-dark" data-autofocus onClick={() => game.continueLatest()}>
                {t('menu.continue')}
              </Button>
            )}
            <Button size="lg" variant={canContinue ? 'secondary' : 'primary'} icon="icons/game/plus" onClick={() => (ui.menuScreen.value = 'newgame')}>
              {t('menu.new')}
            </Button>
            <Button size="lg" icon="icons/game/import" onClick={() => ((ui.savesMode.value = 'load'), openModal(ui, 'saves'))}>
              {t('menu.load')}
            </Button>
            <Button size="lg" icon="icons/game/gear" onClick={() => openModal(ui, 'settings')}>
              {t('menu.settings')}
            </Button>
            <Button size="lg" icon="icons/game/star" onClick={() => openModal(ui, 'credits')}>
              {t('menu.credits')}
            </Button>
          </nav>
        </Panel>
      </div>
    </div>
  );
}
