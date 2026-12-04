/**
 * Event registry for the EPUB loader.
 *
 * Kept out of `epub-loader.ts` (ADR-278 shrink-only ratchet): the loader's
 * on/off/emit bookkeeping is a self-contained concern. `EventCallback` is
 * aligned exactly with epub.js's own rendition event listener typing
 * (`Rendition['on']`), so the loader and its rendition handle accept the same
 * callback shapes epub.js itself accepts.
 */
import type { Rendition } from '@intity/epub-js';

export type EventCallback = Parameters<Rendition['on']>[1];

export class LoaderEventRegistry {
  private readonly listeners = new Map<string, Set<EventCallback>>();

  constructor(private readonly onEvent?: (event: string, data: unknown) => void) {}
  emit(event: string, data: unknown): void {
    this.onEvent?.(event, data);
    const listeners = this.listeners.get(event);
    if (listeners) {
      for (const cb of listeners) {
        (cb as (data: unknown) => void)(data);
      }
    }
  }

  on(event: string, callback: EventCallback): void {
    let listeners = this.listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.listeners.set(event, listeners);
    }
    listeners.add(callback);
  }

  off(event: string, callback: EventCallback): void {
    this.listeners.get(event)?.delete(callback);
  }

  clear(): void {
    this.listeners.clear();
  }
}
