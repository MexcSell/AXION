import { useSyncExternalStore } from 'react';
import type { HelpEntry } from './registry';

/**
 * The help registry (all ? texts, ~75 kB of prose) is not needed for the first screen. It loads in its own chunk:
 * when help is opened or a "?" is hovered or focused.
 * Until then a "?" shows a neutral label; the text never appears wrong, it just arrives a moment later.
 * When the chunk fails to load, the failure is recorded (useHelpError) and the next loadHelp() tries again.
 */
type Registry = typeof import('./registry');
let reg: Registry | null = null;
let pending: Promise<Registry> | null = null;
let failed = false;
let attempts = 0;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** A browser may keep a failed module fetch in its module map, so a retry that gets the same failure asks for the same
 *  same-origin file again under a fresh query. */
async function importRegistry(attempt: number): Promise<Registry> {
  try { return await import('./registry'); } catch (e) {
    const url = attempt > 0 ? /imported module: (\S+)/.exec(String((e as Error | undefined)?.message))?.[1] : undefined;
    if (!url || new URL(url, location.href).origin !== location.origin) throw e;
    return (await import(/* @vite-ignore */ `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`)) as Registry;
  }
}

export function loadHelp(): Promise<Registry> {
  if (pending) return pending;
  if (failed) { failed = false; notify(); }
  return (pending = importRegistry(attempts++).then(
    (m) => { reg = m; notify(); return m; },
    (e: unknown) => { pending = null; failed = true; notify(); throw e; },
  ));
}
/** Fire-and-forget load: a failure is shown through useHelpError, never left as an unhandled rejection. */
export const warmHelp = (): void => { loadHelp().catch(() => {}); };
export const useHelpRegistry = (): Registry | null => useSyncExternalStore(subscribe, () => reg);
/** True after the help chunk failed to load, until the next attempt starts. */
export const useHelpError = (): boolean => useSyncExternalStore(subscribe, () => failed);
export const LOADING_HELP: HelpEntry = { title: 'Help', what: 'Loading the help text…' };
export const HELP_FAILED_TEXT = 'Help text could not be loaded.';
