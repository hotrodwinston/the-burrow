/**
 * House season and theme contract.
 *
 * Kept minimal for the open-source starter so the Everyday (`base`) jewel theme
 * works without the seasonal Christmas module.
 */

const SEASON_NAMES = ['base', 'halloween', 'christmas'] as const;
type SeasonName = (typeof SEASON_NAMES)[number];
export const SEASON_THEMES = SEASON_NAMES;
export type SeasonTheme = SeasonName;

const THEME_NAMES = ['base', 'halloween', 'christmas', 'christmas-evergreen', 'christmas-gingerbread'] as const;
type ThemeName = (typeof THEME_NAMES)[number];

export const LOOKS = [
  { id: 'fireside', name: 'Fireside red', theme: 'christmas' },
  { id: 'evergreen', name: 'Evergreen', theme: 'christmas-evergreen' },
  { id: 'gingerbread', name: 'Gingerbread', theme: 'christmas-gingerbread' },
] as const satisfies readonly { id: string; name: string; theme: ThemeName }[];

export type SeasonPayload = { name: SeasonName; theme: ThemeName };
export const BASE_SEASON: SeasonPayload = { name: 'base', theme: 'base' };

export function isSeasonTheme(raw: string | undefined): raw is SeasonTheme {
  return raw !== undefined && (SEASON_THEMES as readonly string[]).includes(raw);
}

type Edition = string;
type HuntState = 'coming' | 'hiding' | 'found' | 'over';
type ChristmasHunt = { state: HuntState; mine: number; out: number; total: number };
export type ChristmasWidget = {
  edition: Edition;
  familyNumber: number;
  hunt: ChristmasHunt | null;
} | null;
export type ChristmasPanelBlock = { edition: Edition; familyNumber: number } | null;
