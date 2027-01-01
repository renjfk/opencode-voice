# Synth Cache Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring back the pre-2.0 per-utterance TTS audio cache so re-speaking the same text skips synthesis.

**Architecture:** New bounded LRU module `src/tts/cache.ts` (40 entries / 80 MB, keyed by engine+lang+voice+exact text, failures never stored). `createTtsMachine` consults it in `synthesize()` for both VieNeu and Piper-fallback paths; playback rate stays out of the key (tempo applies at play time).

**Tech Stack:** TypeScript, Bun test.

**Spec:** Conversation 2027-01-02 — user picked synth cache from the dropped-features list.

## Global Constraints

- TDD: failing tests first.
- Never cache failed/aborted synthesis.
- `npm run check && npm test` green before commit/release.

---

### Task 1: Cache module + session integration

**Files:**

- Create: `src/tts/cache.ts`, `src/tts/cache.test.ts`
- Modify: `src/tts/session.ts`, `src/tts/session.test.ts`

**Interfaces:**

- Produces: `createSynthCache({maxEntries?, maxBytes?}): SynthCache` with `get/set/clear/size/bytes`; `synthCacheKey(engine, lang, voice, text): string`.

- [ ] **Step 1: Write failing tests** — cache LRU eviction by entries and bytes, get refreshes recency, oversized wav not stored; session: re-speaking same reply reuses audio (synth call count unchanged), voice change misses, Piper fallback hits cache on second speak.
- [ ] **Step 2: Run, verify RED.**
- [ ] **Step 3: Implement cache + wire into `synthesize()`/dispose.**
- [ ] **Step 4: Run full gate, commit, release patch, verify CI/npm.**
