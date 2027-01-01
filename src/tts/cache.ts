// Per-segment synth audio cache: re-speaking the same text (toggle the
// reply off/on, another session with the same reply) reuses the WAV instead
// of paying inference again. Keyed by engine + language + voice + exact
// text; playback rate is NOT part of the key (tempo applies at play time).
// Failures are never stored (callers only set after a successful synth).
// Bounded by entries and bytes, oldest-first eviction. One instance per
// TTS machine, so tests stay isolated.

export interface SynthCache {
  get(key: string): Buffer | undefined;
  set(key: string, wav: Buffer): void;
  clear(): void;
  readonly size: number;
  readonly bytes: number;
}

export const SYNTH_CACHE_MAX_ENTRIES = 40;
export const SYNTH_CACHE_MAX_BYTES = 80 * 1024 * 1024;

export function synthCacheKey(engine: string, lang: string, voice: string, text: string): string {
  return JSON.stringify([engine, lang, voice, text]);
}

export function createSynthCache(
  opts: { maxEntries?: number; maxBytes?: number } = {},
): SynthCache {
  const maxEntries = Math.max(1, opts.maxEntries ?? SYNTH_CACHE_MAX_ENTRIES);
  const maxBytes = Math.max(1, opts.maxBytes ?? SYNTH_CACHE_MAX_BYTES);
  const entries = new Map<string, Buffer>();
  let bytes = 0;

  const drop = (key: string): void => {
    const wav = entries.get(key);
    if (wav) {
      entries.delete(key);
      bytes -= wav.length;
    }
  };

  return {
    get(key) {
      const wav = entries.get(key);
      if (!wav) return undefined;
      entries.delete(key);
      entries.set(key, wav); // refresh recency
      return wav;
    },
    set(key, wav) {
      if (wav.length > maxBytes) return; // can never fit; skip storing
      drop(key);
      entries.set(key, wav);
      bytes += wav.length;
      while (entries.size > maxEntries || bytes > maxBytes) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        drop(oldest);
      }
    },
    clear() {
      entries.clear();
      bytes = 0;
    },
    get size() {
      return entries.size;
    },
    get bytes() {
      return bytes;
    },
  };
}
