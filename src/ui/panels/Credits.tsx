import credits from '../../../assets-src/credits.json';
import { t } from '../../content/i18n';
import { Modal } from '../kit/Modal';
import { useScrollEdges } from '../hud/scroll';
import { playUi } from '../kit/sound';

interface Entry { id: string; title: string; author: string; source: string; license: string }
interface Group { author: string; license: string; entries: Entry[] }

/** Credits ledger entries grouped by author and licence, in ledger order. */
export function creditGroups(entries: readonly Entry[]): Group[] {
  const groups: Group[] = [];
  for (const e of entries) {
    const g = groups.find((x) => x.author === e.author && x.license === e.license);
    if (g) g.entries.push(e);
    else groups.push({ author: e.author, license: e.license, entries: [e] });
  }
  return groups;
}

const GROUPS = creditGroups((credits as { entries: Entry[] }).entries);

/** Who made the art, sound and fonts, from assets-src/credits.json (the same ledger as CREDITS.md). */
export function CreditsModal({ onClose }: { onClose: () => void }) {
  const scroll = useScrollEdges();
  return (
    <Modal open title={t('credits.title')} onClose={onClose} class="hud-modal hud-modal--credits">
      <p class="hud-note">{t('credits.intro')}</p>
      <div class="hud-modal__scroll hud-scroll" data-scroll="credits" ref={scroll}>
        <ul class="hud-credits">
          {GROUPS.map((g) => (
            <li key={`${g.author}|${g.license}`} class="hud-credit">
              <div class="hud-credit__head">
                <strong>{g.author}</strong>
                <span class="hud-chip">{g.license}</span>
              </div>
              <p class="hud-credit__works">
                {g.entries.map((e, i) => (
                  <span key={e.id}>
                    {i > 0 && ', '}
                    <a class="hud-credit__link" href={e.source} target="_blank" rel="noopener noreferrer" onClick={() => playUi('click')}>
                      {e.title}
                    </a>
                  </span>
                ))}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
