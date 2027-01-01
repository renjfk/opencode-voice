// TinyASR transcriber: spawns a small C harness linked against Telegram's
// libtinyasr (built by scripts/install-tinyasr.sh, not bundled). The harness
// loads one quantized pack per call (fast, ~0.2 s), reads f32le mono 16 kHz
// PCM on stdin, and prints word-JSON lines on stdout. Language is one code
// per recognition; "auto" first runs the harness's tinylid detect mode.
import { spawn as nodeSpawn, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseWav } from "../audio/wav.ts";
import type { Logger, TranscribeOptions, Transcriber } from "../types.ts";
import { errorMessage } from "../types.ts";
import { abortError } from "./long.ts";

export interface TinyasrOptions {
  readonly bin: string;
  readonly modelDir: string;
  readonly threads?: number;
}

interface StreamLike {
  on(event: "data", cb: (chunk: Buffer) => void): unknown;
}

export interface TinyasrChild {
  readonly stdin: {
    end(data?: Buffer): void;
    on(event: "error", cb: (err: Error) => void): unknown;
  } | null;
  readonly stdout: StreamLike | null;
  readonly stderr: StreamLike | null;
  on(event: "close" | "error", listener: (...args: unknown[]) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface TinyasrDeps {
  spawn(cmd: string, args: readonly string[], opts: SpawnOptions): TinyasrChild;
  existsSync(p: string): boolean;
}

const realDeps: TinyasrDeps = {
  spawn: (cmd, args, opts) => nodeSpawn(cmd, [...args], opts),
  existsSync: (p) => fs.existsSync(p),
};

export const TINYASR_PACKS = {
  vi: { file: "vi.tzf", lang: "vi" },
  en: { file: "en-ru-uk.tzf", lang: "en" },
} as const;
type TinyPack = keyof typeof TINYASR_PACKS;

const VAD_FILE = "silero_vad.onnx";
const LID_FILE = "tinylid.bin";
const PARA_FILE = "tinypar.tpar";
export const TARGET_RATE = 16000;

export function defaultTinyasrDir(): string {
  return path.join(os.homedir(), ".local", "share", "opencode-voice", "tinyasr");
}
export function defaultTinyasrBin(): string {
  return path.join(defaultTinyasrDir(), "tinyasr-transcribe");
}
export function defaultTinyasrModelDir(): string {
  return path.join(defaultTinyasrDir(), "models");
}

const INSTALL_HINT =
  "TinyASR is not installed — run scripts/install-tinyasr.sh in the opencode-voice repo first";

/** True when the harness binary, VAD and at least one language pack exist. */
export function tinyasrAvailable(opts: TinyasrOptions, deps: Partial<TinyasrDeps> = {}): boolean {
  const d = { ...realDeps, ...deps };
  return (
    d.existsSync(opts.bin) &&
    d.existsSync(path.join(opts.modelDir, VAD_FILE)) &&
    ((Object.values(TINYASR_PACKS) as { file: string }[]).some((p) =>
      d.existsSync(path.join(opts.modelDir, p.file)),
    ) ||
      false)
  );
}

function lastLine(text: string): string {
  return text.trim().split("\n").pop()?.trim() ?? "";
}

/** WAV s16 -> mono f32 at 16 kHz (linear resample when needed). */
export function wavToF32(wav: Buffer): Buffer {
  const info = parseWav(wav);
  if (!info || info.bits !== 16 || info.channels < 1) {
    throw new Error("TinyASR needs a 16-bit WAV clip");
  }
  const frame = info.channels * 2;
  const frames = Math.floor(info.data.length / frame);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let ch = 0; ch < info.channels; ch++) {
      sum += info.data.readInt16LE(i * frame + ch * 2) / 32768;
    }
    mono[i] = sum / info.channels;
  }
  let samples: Float32Array = mono;
  if (info.sampleRate !== TARGET_RATE) {
    const outLen = Math.max(1, Math.round((frames * TARGET_RATE) / info.sampleRate));
    samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = (i * info.sampleRate) / TARGET_RATE;
      const j = Math.min(frames - 1, Math.floor(pos));
      const frac = pos - j;
      const next = Math.min(frames - 1, j + 1);
      samples[i] = (mono[j] as number) * (1 - frac) + (mono[next] as number) * frac;
    }
  }
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
}

interface Word {
  readonly text?: unknown;
  readonly join?: unknown;
}

function joinWords(lines: string[]): string {
  let text = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let words: unknown;
    try {
      words = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!Array.isArray(words)) continue;
    for (const w of words as Word[]) {
      if (typeof w?.text !== "string" || !w.text) continue;
      if (text && w.join !== true && !text.endsWith("\n") && !text.endsWith(" ")) text += " ";
      text += w.text;
    }
  }
  return text.trim();
}

export function createTinyasrTranscriber(
  opts: TinyasrOptions,
  deps: Partial<TinyasrDeps> = {},
  logger?: Logger,
): Transcriber {
  const d: TinyasrDeps = { ...realDeps, ...deps };
  const threads = String(Math.max(1, Math.min(16, opts.threads ?? 4)));
  const modelPath = (pack: TinyPack): string => path.join(opts.modelDir, TINYASR_PACKS[pack].file);
  const vadPath = path.join(opts.modelDir, VAD_FILE);

  function run(args: readonly string[], pcm: Buffer, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      let child: TinyasrChild;
      try {
        child = d.spawn(opts.bin, args, { stdio: ["pipe", "pipe", "pipe"] });
      } catch (err) {
        reject(new Error(`${INSTALL_HINT} (${errorMessage(err)})`));
        return;
      }
      let out = "";
      let errText = "";
      let settled = false;
      const done = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = (): void => {
        try {
          child.kill("SIGKILL");
        } catch {}
        done(() => reject(abortError()));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.stderr?.on("data", (c: Buffer) => {
        errText = (errText + c.toString()).slice(-1000);
      });
      child.stdin?.on?.("error", () => {});
      child.on("error", (...args: unknown[]) =>
        done(() => reject(new Error(`${INSTALL_HINT} (${errorMessage(args[0])})`))),
      );
      child.on("close", (...args: unknown[]) =>
        done(() => {
          const code = typeof args[0] === "number" ? args[0] : null;
          if (signal?.aborted) reject(abortError());
          else if (code === 0) resolve(out);
          else
            reject(
              new Error(
                `TinyASR failed (exit ${code})${lastLine(errText) ? `: ${lastLine(errText)}` : ""}`,
              ),
            );
        }),
      );
      try {
        child.stdin?.end(pcm);
      } catch {
        // close/error handlers settle the promise
      }
    });
  }

  async function pickPack(
    language: TranscribeOptions["language"],
    pcm: Buffer,
    signal?: AbortSignal,
  ): Promise<TinyPack> {
    if (language === "vi" || language === "en") return language;
    // auto: tinylid hears speech only; on any failure fall back to vi.
    const lid = path.join(opts.modelDir, LID_FILE);
    if (!d.existsSync(lid)) return "vi";
    try {
      const detected = (await run(["detect", lid, vadPath, "vi,en"], pcm, signal)).trim();
      return detected === "en" ? "en" : "vi";
    } catch {
      if (signal?.aborted) throw abortError();
      return "vi";
    }
  }

  return {
    async transcribe(wav, transcribeOpts) {
      if (!d.existsSync(opts.bin)) throw new Error(INSTALL_HINT);
      const pcm = wavToF32(wav);
      const pack = await pickPack(transcribeOpts.language, pcm, transcribeOpts.signal);
      if (!d.existsSync(modelPath(pack)) || !d.existsSync(vadPath)) {
        throw new Error(`TinyASR ${pack} pack not installed in ${opts.modelDir} — ${INSTALL_HINT}`);
      }
      const args = ["transcribe", modelPath(pack), vadPath, TINYASR_PACKS[pack].lang, threads];
      const para = path.join(opts.modelDir, PARA_FILE);
      if (d.existsSync(para)) args.push(para);
      const started = Date.now();
      const out = await run(args, pcm, transcribeOpts.signal);
      logger?.log(
        "stt",
        `tinyasr ${pack} ${Math.round(wavToF32Len(pcm))}ms audio in ${Date.now() - started}ms`,
      );
      return joinWords(out.split("\n"));
    },
    async warm() {},
    describe: () => "tinyasr",
    async dispose() {},
  };
}

function wavToF32Len(pcm: Buffer): number {
  return (pcm.length / 4 / TARGET_RATE) * 1000;
}
