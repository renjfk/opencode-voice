import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { wrapPcm } from "../audio/wav.ts";
import { createTinyasrTranscriber, tinyasrAvailable, type TinyasrChild } from "./tinyasr.ts";

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  sent: Buffer[] = [];
  signals: string[] = [];
  constructor(
    readonly cmd: string,
    readonly args: readonly string[],
    private readonly reply: { out: string; code: number },
  ) {
    super();
    this.stdin.on("data", (c: Buffer) => this.sent.push(c));
    this.stdin.on("end", () => {
      queueMicrotask(() => {
        if (reply.out) this.stdout.write(reply.out);
        this.stdout.end();
        this.emit("close", reply.code, null);
      });
    });
  }
  kill(sig: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(sig);
    return true;
  }
}

function harness(
  replies: Array<{ out: string; code: number }>,
  exists: (p: string) => boolean = () => true,
) {
  const children: FakeChild[] = [];
  const queue = [...replies];
  const transcriber = createTinyasrTranscriber(
    { bin: "/tiny/tinyasr-transcribe", modelDir: "/tiny/models", threads: 4 },
    {
      spawn: (cmd, args) => {
        const c = new FakeChild(cmd, args, queue.shift() ?? { out: "", code: 0 });
        children.push(c);
        return c as unknown as TinyasrChild;
      },
      existsSync: exists,
    },
  );
  return { transcriber, children };
}

const wav16k = wrapPcm(Buffer.alloc(32000), 16000); // 1 s of silence

describe("tinyasr transcriber", () => {
  test("vi: uses the vi pack and joins words, honoring join:true", async () => {
    const h = harness([
      {
        out:
          '[{"text":"Xin","start":0,"end":0.5},{"text":"chào","start":0.5,"end":0.9},{"text":",","start":0.9,"end":1,"join":true}]\n' +
          '[{"text":"\\n\\n","start":1,"end":1,"join":true},{"text":"đoạn","start":1,"end":1.2}]\n',
        code: 0,
      },
    ]);
    const text = await h.transcriber.transcribe(wav16k, { language: "vi" });
    expect(text).toBe("Xin chào,\n\nđoạn");
    expect(h.children[0]?.args).toEqual([
      "transcribe",
      "/tiny/models/vi.tzf",
      "/tiny/models/silero_vad.onnx",
      "vi",
      "4",
      "/tiny/models/tinypar.tpar",
    ]);
    // 1 s at 16 kHz as f32le mono.
    expect(Buffer.concat(h.children[0]?.sent ?? []).length).toBe(16000 * 4);
  });

  test("en: uses the en-ru-uk pack", async () => {
    const h = harness([{ out: '[{"text":"Hello","start":0,"end":0.5}]\n', code: 0 }]);
    expect(await h.transcriber.transcribe(wav16k, { language: "en" })).toBe("Hello");
    expect(h.children[0]?.args[1]).toBe("/tiny/models/en-ru-uk.tzf");
    expect(h.children[0]?.args[3]).toBe("en");
  });

  test("auto: tinylid detect picks the pack, then transcribes", async () => {
    const h = harness([
      { out: "en\n", code: 0 },
      { out: '[{"text":"Detected","start":0,"end":0.5}]\n', code: 0 },
    ]);
    expect(await h.transcriber.transcribe(wav16k, { language: "auto" })).toBe("Detected");
    expect(h.children[0]?.args).toEqual([
      "detect",
      "/tiny/models/tinylid.bin",
      "/tiny/models/silero_vad.onnx",
      "vi,en",
    ]);
    expect(h.children[1]?.args[1]).toBe("/tiny/models/en-ru-uk.tzf");
  });

  test("auto: failed detection falls back to vi", async () => {
    const h = harness([
      { out: "", code: 1 },
      { out: '[{"text":"Fallback","start":0,"end":0.5}]\n', code: 0 },
    ]);
    expect(await h.transcriber.transcribe(wav16k, { language: "auto" })).toBe("Fallback");
    expect(h.children[1]?.args[1]).toBe("/tiny/models/vi.tzf");
  });

  test("missing binary: error names the install script", async () => {
    const h = harness([], () => false);
    const err = await h.transcriber.transcribe(wav16k, { language: "vi" }).catch((e: Error) => e);
    expect((err as Error).message).toContain("install-tinyasr.sh");
  });

  test("8 kHz input is resampled to 16 kHz f32", async () => {
    const h = harness([{ out: "[]\n", code: 0 }]);
    await h.transcriber.transcribe(wrapPcm(Buffer.alloc(16000), 8000), { language: "vi" });
    expect(Buffer.concat(h.children[0]?.sent ?? []).length).toBe(16000 * 4);
  });

  test("harness failure rejects with its stderr tail", async () => {
    const h = harness([{ out: "", code: 1 }]);
    const err = await h.transcriber.transcribe(wav16k, { language: "vi" }).catch((e: Error) => e);
    expect((err as Error).message).toContain("TinyASR failed");
  });

  test("abort kills the harness process", async () => {
    const children: FakeChild[] = [];
    const transcriber = createTinyasrTranscriber(
      { bin: "/tiny/tinyasr-transcribe", modelDir: "/tiny/models" },
      {
        spawn: (cmd, args) => {
          const c = new FakeChild(cmd, args, { out: "", code: 0 });
          // Never ends on its own: stdin end reply happens, but abort races first.
          c.stdin.removeAllListeners("end");
          children.push(c);
          return c as unknown as TinyasrChild;
        },
        existsSync: () => true,
      },
    );
    const ac = new AbortController();
    const p = transcriber.transcribe(wav16k, { language: "vi", signal: ac.signal });
    await new Promise((r) => setImmediate(r)); // let it spawn first
    ac.abort();
    await expect(p).rejects.toThrow();
    expect(children[0]?.signals).toContain("SIGKILL");
  });

  test("availability needs the binary, VAD and at least one pack", () => {
    const opts = { bin: "/tiny/bin", modelDir: "/tiny/models" };
    expect(tinyasrAvailable(opts, { existsSync: () => true })).toBe(true);
    expect(tinyasrAvailable(opts, { existsSync: (p) => !p.endsWith(".tzf") })).toBe(false);
    expect(tinyasrAvailable(opts, { existsSync: () => false })).toBe(false);
  });
});
