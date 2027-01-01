import { describe, expect, test } from "bun:test";
import { createSynthCache, synthCacheKey } from "./cache.ts";

const wav = (n: number) => Buffer.alloc(n, 1);

describe("synth cache", () => {
  test("keys separate engine, lang, voice and text", () => {
    const base = synthCacheKey("vieneu", "vi", "Mai Anh", "Xin chào.");
    expect(synthCacheKey("vieneu", "vi", "Mai Anh", "Xin chào.")).toBe(base);
    expect(synthCacheKey("piper", "vi", "Mai Anh", "Xin chào.")).not.toBe(base);
    expect(synthCacheKey("vieneu", "en", "Mai Anh", "Xin chào.")).not.toBe(base);
    expect(synthCacheKey("vieneu", "vi", "Ngọc", "Xin chào.")).not.toBe(base);
    expect(synthCacheKey("vieneu", "vi", "Mai Anh", "Xin chào!")).not.toBe(base);
  });

  test("get returns the wav and refreshes recency; oldest evicts first", () => {
    const c = createSynthCache({ maxEntries: 2, maxBytes: 1_000_000 });
    c.set("a", wav(10));
    c.set("b", wav(10));
    expect(c.get("a")?.length).toBe(10); // a now newest
    c.set("c", wav(10)); // evicts b
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")?.length).toBe(10);
    expect(c.size).toBe(2);
  });

  test("byte budget evicts oldest; re-set replaces bytes", () => {
    const c = createSynthCache({ maxEntries: 40, maxBytes: 25 });
    c.set("a", wav(10));
    c.set("b", wav(10));
    c.set("c", wav(10)); // 30 > 25: evicts a
    expect(c.get("a")).toBeUndefined();
    expect(c.bytes).toBe(20);
    c.set("b", wav(5));
    expect(c.bytes).toBe(15);
    expect(c.get("b")?.length).toBe(5);
  });

  test("a wav larger than the whole budget is not stored", () => {
    const c = createSynthCache({ maxEntries: 40, maxBytes: 100 });
    c.set("big", wav(101));
    expect(c.get("big")).toBeUndefined();
    expect(c.size).toBe(0);
  });

  test("clear empties the cache", () => {
    const c = createSynthCache();
    c.set("a", wav(10));
    c.clear();
    expect(c.size).toBe(0);
    expect(c.bytes).toBe(0);
    expect(c.get("a")).toBeUndefined();
  });
});
