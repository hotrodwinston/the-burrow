/** The house name saved in the admin section, or The Burrow when none is set. */
export const DEFAULT_HOUSE_NAME = 'The Burrow';

export function houseNameOf(name: string | null | undefined): string {
  return name?.trim() || DEFAULT_HOUSE_NAME;
}
