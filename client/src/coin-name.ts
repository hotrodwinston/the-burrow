/**
 * The house's coin name, as a parent sets it on the admin page (Integrations →
 * "Server and house" → Coin name) and as the server sends it in `branding`.
 *
 * DEFAULTS to "Coin" and follows whatever the parent saved. Every page and the
 * wall read it through `useCoinName()`; a pure helper takes it as its last
 * argument so a test can pass any name.
 */
import { useSyncExternalStore } from 'react';

export const DEFAULT_COIN_NAME = 'Coin';

let current = DEFAULT_COIN_NAME;
const listeners = new Set<() => void>();

/** The coin name in force. Blank or missing resets it to "Coin". */
export function coinName(): string {
  return current;
}

/** Set the coin name (from `branding.coinName`). A blank value means "Coin". */
export function setCoinName(value: string | null | undefined): void {
  const next = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_COIN_NAME;
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The coin name for a component; draws again when a parent saves a new one. */
export function useCoinName(): string {
  return useSyncExternalStore(subscribe, coinName, coinName);
}
