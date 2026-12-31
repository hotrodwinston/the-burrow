export const MAP_FLOOR_STORAGE_KEY = 'burrow.map.floor';
type FloorStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function readMapFloor(storage: FloorStorage, fallback = 1): number {
  try {
    const stored = storage.getItem(MAP_FLOOR_STORAGE_KEY);
    if (stored === null) return fallback;
    const floor = Number(stored);
    return Number.isSafeInteger(floor) && floor >= 1 ? floor : fallback;
  } catch {
    return fallback;
  }
}

export function writeMapFloor(storage: FloorStorage, floor: number): void {
  try {
    storage.setItem(MAP_FLOOR_STORAGE_KEY, String(floor));
  } catch {
    // A private browser can deny storage; the current screen still switches.
  }
}

export function createMapUnfoldGate() {
  let claimed = false;
  let active = false;
  return {
    claim(reducedMotion: boolean): boolean {
      if (claimed) return false;
      claimed = true;
      active = !reducedMotion;
      return active;
    },
    finish(animationName: string, isOverlay: boolean): boolean {
      if (isOverlay && animationName === 'map-unfold-clear') active = false;
      return active;
    },
  };
}

export const mapUnfoldGate = createMapUnfoldGate();
