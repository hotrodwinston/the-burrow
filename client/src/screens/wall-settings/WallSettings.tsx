/**
 * The parents' wall settings page (run ISA wall-kit, build
 * plan A-R2; approved mockup beats-9-parents.html): the hub lists the
 * sections that are on, and a section's address draws that section alone.
 * App.tsx routes here only while wallSettingsPage says the address is a page.
 *
 * The hub is a phone page in the same look as the sections: the ground's
 * --on-* inks above, one big cream button per section with the card's --ink.
 */
import type { Person } from '../../api.ts';
import { useCoinName } from '../../coin-name.ts';
import { WALL_SETTINGS_PATH, WALL_SETTINGS_SECTIONS } from './sections.ts';
import './wall-settings.css';

export function WallSettings({ me, page, go }: { me: Person; page: string; go: (href: string) => void }) {
  const coin = useCoinName();
  const on = WALL_SETTINGS_SECTIONS.filter((section) => section.ready);
  const open = page === 'hub' ? null : on.find((section) => section.id === page);
  if (open) return <open.Section me={me} go={go} />;
  return (
    <section className="wall-hub" aria-label="The kitchen wall">
      <header className="wall-hub-head">
        <h1>The kitchen wall</h1>
        <p>Everything the family sees on the kitchen screen. Set it from your phone.</p>
      </header>
      <ul className="wall-hub-list">
        {on.map((section) => (
          <li key={section.id}>
            <button
              type="button"
              className="wall-hub-button"
              data-wall-setting={section.id}
              onClick={() => go(`${WALL_SETTINGS_PATH}/${section.id}`)}
            >
              <span>{section.labelWith ? section.labelWith(coin) : section.label}</span>
              <span className="wall-hub-arrow" aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
