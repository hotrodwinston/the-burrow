import { MAP_PLAN } from '../../../server/modules/map/plan.ts';

export type MapPinInput = {
  id: string;
  x: number;
  y: number;
  interactive: boolean;
  box?: { left: number; top: number; right: number; bottom: number };
};

export type MapPinGap = {
  x: number;
  y: number;
};

export type MapPinOffset = {
  x: number;
  y: number;
};

export type MapPinBounds = {
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  targetSize?: number;
};

export const MAP_PIN_FAN_RADIUS = 24;

// The 44px touch target at the nominal 610px floor and 830px room widths.
// Height follows the generated canvas or each room's own crop aspect.
export const MAP_FLOOR_PIN_GAP: MapPinGap = {
  x: 44 / 610 * 100,
  y: 44 / (610 * MAP_PLAN.canvas.height / MAP_PLAN.canvas.width) * 100,
};
export function roomPinGap(crop: { w: number; h: number }): MapPinGap {
  return { x: 44 / 830 * 100, y: 44 / (830 * crop.h / crop.w) * 100 };
}

function pinsCollide(a: MapPinInput, b: MapPinInput, gap: MapPinGap): boolean {
  const dx = (a.x - b.x) / gap.x;
  const dy = (a.y - b.y) / gap.y;
  return dx ** 2 + dy ** 2 < 1;
}

function roundToTwo(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function fanMapPins(
  pins: readonly MapPinInput[],
  gap: MapPinGap,
  radius = MAP_PIN_FAN_RADIUS,
): Map<string, MapPinOffset> {
  const candidates = pins
    .filter((pin) => pin.interactive)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const remaining = new Set(candidates.map((_, index) => index));
  const offsets = new Map<string, MapPinOffset>();

  for (let start = 0; start < candidates.length; start += 1) {
    if (!remaining.delete(start)) continue;

    const members: MapPinInput[] = [];
    const pending = [start];
    while (pending.length > 0) {
      const current = pending.pop()!;
      members.push(candidates[current]!);

      for (const other of remaining) {
        if (!pinsCollide(candidates[current]!, candidates[other]!, gap)) continue;
        remaining.delete(other);
        pending.push(other);
      }
    }

    if (members.length < 2) continue;
    // Order by POSITION, then id: the leftmost pin takes the leftward slot
    // (theta = pi), so a pair fans AWAY from each other instead of by id
    // order. Found on live 2026-08-24: the Living Room TV light sits to the
    // right of the Apple TV, and id order ('light' < 'media') pushed the light
    // left INTO the TV, leaving a 6px overlap.
    members.sort((a, b) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    // A 24px radius clears a pair (48px apart) but not a ring of three or
    // more: adjacent members of an n-ring sit 2R*sin(pi/n) apart, so the
    // radius grows until that chord clears the 44px touch floor.
    const chord = 2 * Math.sin(Math.PI / members.length);
    const fanRadius = members.length > 2 ? Math.max(radius, Math.ceil(44 / chord) + 1) : radius;

    for (const [index, member] of members.entries()) {
      const theta = Math.PI + (2 * Math.PI * index) / members.length;
      offsets.set(member.id, {
        x: roundToTwo(fanRadius * Math.cos(theta)),
        y: roundToTwo(fanRadius * Math.sin(theta)),
      });
    }
  }

  return offsets;
}
