import type { ReactNode } from 'react';
import type { WallDoor, WallPanel } from '../contract.ts';
import { usePensieveTurn, wallSlides } from '../../screens/PensieveWall.tsx';
import { WallHeader } from './WallHeader.tsx';
import { TodayCard } from './TodayCard.tsx';
import { TasksCard } from './TasksCard.tsx';
import { PhotoCard } from './PhotoCard.tsx';
import { VerseCard } from './VerseCard.tsx';
import { Dock } from './Dock.tsx';
import { PINNED_MAX } from './pinned.tsx';
import { dinnerOn } from '../dinner/dinner.ts';
import { PinnedActions, pinnedSpells } from './pinned.tsx';
import { wallPlacesOn, wallPlacesToday, WallPlacesShown, type WallPlaceId } from './places.ts';
import { DinnerLine } from '../dinner/DinnerLine.tsx';
import { houseDay } from './header.ts';
import { houseNameOf } from '../../house-name.ts';
import '../wall-places.css';

/**
 * The home board: the approved mockup (design/wall-home-mockup.html) carrying
 * the family's live GET /api/panel answer. Header, Today, Tasks, the
 * photo, Today's verse, and the dock, each in the mockup's
 * place and size on the 1920 by 1080 stage. Nothing on it scrolls.
 *
 * The board's new places (places.ts, run ISA wall-kit): the
 * weather and the Timer control in the header, the faces and the dinner on
 * Today, the balances and a countdown on Tasks. Each is drawn only while its
 * lane is on, and the dinner
 * only on a day that has one, the faces only once a face is chosen, the
 * countdown only on a day with one to come (wallPlacesToday); the shell names those that are
 * in the stage's `data-places`, and wall-places.css makes room for them only
 * then. The Today card reads them from WallPlacesShown.
 */
export function HomeBoard({
  panel,
  now,
  lost,
  onDoor,
  onRing,
  onMemories,
  under = false,
  pat,
  places = wallPlacesOn(),
}: {
  panel: WallPanel | null;
  now: Date;
  lost: string | null;
  onDoor: (door: WallDoor) => void;
  onRing: (id: string) => void;
  /** Open the memories viewer on the photo at this address. */
  onMemories?: (src: string) => void;
  /** True while the memories viewer covers the board: it stays mounted, hidden and inert. */
  under?: boolean;
  pat: ReactNode;
  /** The places that are on: every lane's switch, unless a test names them. */
  places?: readonly WallPlaceId[];
}) {
  const blocks = panel?.blocks;
  const houseName = houseNameOf(panel?.branding?.houseName);
  const turn = usePensieveTurn(wallSlides(blocks?.pensieve).length);
  const day = houseDay(now);
  const shown = wallPlacesToday(places, blocks?.grocery?.dinner, day, blocks?.map?.weather, now, blocks?.pensieve?.people, blocks?.calendar?.countdowns);
  // The short row of household scenes, only while the house has a castable one.
  // When the house can speak, one of its four slots says dinner is ready.
  const dinner = dinnerOn(blocks?.grocery?.dinner, day);
  const announceText = panel?.announce?.configured === true && dinner ? `Dinner is ready: ${dinner}` : null;
  const pinned = pinnedSpells(blocks?.map?.spells, announceText ? PINNED_MAX - 1 : PINNED_MAX);
  const pinnedOn = pinned.length > 0 || announceText !== null;
  return (
    <WallPlacesShown.Provider value={shown}>
    <div className="wall-home" inert={under}>
      <WallHeader now={now} lost={lost} weather={blocks?.map?.weather} places={shown} houseName={houseName} />
      <TodayCard calendar={blocks?.calendar} now={now} health={panel?.health?.calendar} />
      {shown.includes('dinner') ? <div className="wall-place" data-place="dinner"><DinnerLine dinner={blocks?.grocery?.dinner} day={day} /></div> : null}
      <TasksCard board={blocks?.tasks} onRing={onRing} countdowns={blocks?.calendar?.countdowns} now={now} places={shown} />
      {pinnedOn ? <div className="wall-place" data-place="pinned"><PinnedActions spells={blocks?.map?.spells} announceText={announceText} /></div> : null}
      <PhotoCard block={blocks?.pensieve} index={turn} onOpen={onMemories} health={panel?.health?.photos} houseName={houseName} />
      <VerseCard verse={blocks?.verse} bread={blocks?.devotions} pinned={pinnedOn} />
      <Dock onDoor={onDoor} pat={pat} ask={panel?.assistant?.configured === true} />
    </div>
    </WallPlacesShown.Provider>
  );
}
