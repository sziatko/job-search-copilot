import { useSyncExternalStore } from 'react';

/** Whether the light behind the pages (`Glow`) moves: this browser's choice, on until it is
 * turned off. Kept in memory too, so a click works for the session when storage is disabled. */
const STORAGE_KEY = 'jsc-background-motion';
const OFF = 'off';

function read(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== OFF;
  } catch {
    return true;
  }
}

let moves = read();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setBackgroundMotion(next: boolean) {
  try {
    if (next) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, OFF);
  } catch {
    /* storage disabled — the choice just won't survive a reload */
  }
  moves = next;
  for (const listener of listeners) listener();
}

export function useBackgroundMotion(): boolean {
  return useSyncExternalStore(subscribe, () => moves);
}
