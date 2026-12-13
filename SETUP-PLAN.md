# opencode-voice — Windows Setup Record (COMPLETED 2026-12-13)

Speech-to-text + text-to-speech for OpenCode v2.4.4 on native Windows.
Plugin source: this local clone (patched for Windows), loaded via cli.json path.

## Architecture (all local, no cloud)

- **STT**: sox_ng records mic -> local ASR API (`qwen3-asr-0.6b` on the Unsloth
  Studio server, http://127.0.0.1:8888/v1) -> LLM normalization (Qwen4-35B on the
  same server) -> editable review dialog -> prompt sent.
- **TTS**: assistant response -> LLM speech normalization -> Piper (en_US-ryan-high)
  -> raw PCM -> sox playback.
- No local whisper.cpp needed (the STT API path replaced it; a local whisper build
  remains possible via the `whisperPath` option if ever wanted).

## Installed

- sox_ng 14.8.1 (winget `sox_ng.sox_ng`; `sox.exe` alias copied in WinGet\Links)
- piper-tts 1.9.1 (pip; piper.exe in Python312\Scripts)
- Voice model: ~/.local/share/piper-voices/en_US-ryan-high.onnx(+json)
- pycaw (pip; diagnostics only)

## Windows patches applied to this clone

lib/stt.js:
1. Windows recording: sox streams raw PCM on stdout; Node collects chunks and
   assembles the WAV (44-byte header) when sox exits. Reason: the plugin stops
   recordings by killing sox, and a killed sox never finalizes a WAV header and
   loses its buffered tail (verified: file output stalled at 32 KB + placeholder
   size fields; raw stdout streamed continuously and assembled WAVs read back clean).
2. Platform-guarded process kills (no SIGINT/SIGKILL/pkill on win32).
3. `whisperPath` plugin option + friendlier ENOENT message (upstream PR #11).
4. Dropped `-nt` from whisper-cli args (upstream PR #30 — truncated final segment).
5. tmpDir defaults to os.tmpdir() on win32 (was hardcoded /tmp).
6. Windows mic picker: `listInputDevices()` enumerates active capture devices via
   a new pycaw helper (`scripts/win-list-capture-devices.py`), and
   `buildRecordArgs()` records from a named device with `sox -t waveaudio "<name>"`.
   Previously /stt-mic was empty on Windows and recording always used the system
   default. Degrades gracefully (empty picker, default device) if Python/pycaw is
   unavailable. Selection persists in kv ("stt.mic").

lib/tts.js:
1. `piperOnPath()` checks `piper.exe` on win32.
2. Playback uses `sox -t raw ... - -d` on win32 (sox_ng ships no `play` binary).
3. Platform-guarded kills.

lib/llm-client.js + lib/stt.js:
1. Direct `apiKey` / `sttApiKey` plugin options (fallback after `apiKeyEnv` /
   `sttApiKeyEnv` env lookup). Reason: on Windows a terminal opened before a
   `setx` never passes the new env var to children, so an env-var-only key
   silently 401s ("NOT authenticated"). cli.json now carries the key inline;
   the env var remains as an alternative. Both integration-tested.
2. `autoSubmit` option (cli.json: true): ctrl+r stop sends the transcript
   directly instead of opening the editable review dialog. Verified:
   deliverTranscription(submit=true) -> 0 dialog calls, direct send.

test/stt.test.js: updated buildWhisperArgs expectations for the -nt removal.
All 21 tests pass; oxlint clean. (`npm run fmt` fails on 18 pristine files —
pre-existing oxfmt/config mismatch, not from these patches.)

## Configuration

~/.config/opencode/cli.json (backup: cli.json.bak-voice-setup):
- plugin entry: package = this clone, options:
  endpoint/model = http://127.0.0.1:8888/v1 + unsloth/Qwen4-35B-A3B-GGUF,
  apiKeyEnv = UNSLOTH_API_KEY; sttEndpoint/sttModel = same server + qwen3-asr-0.6b,
  sttApiKeyEnv = UNSLOTH_API_KEY
- keybinds disabled (conflicted with plugin keys; still reachable via commands):
  session.rename (ctrl+r), session.redo (<leader>r), opencode.status (<leader>s)
- User env var UNSLOTH_API_KEY set via setx (OpenCode restart required to pick up)

## Gotchas

- **SteelSeries GG must be running**: the default mic is the "SteelSeries Sonar -
  Microphone" VIRTUAL device; with GG closed it streams digital silence while
  still looking Active/unmuted (caused the first failed test; verified fix:
  amplitude 0.00003 -> 0.56 with GG running).
- The Unsloth Studio server must be running for STT + normalization.
- /stt-mic works on Windows: it lists active capture devices (pycaw helper) and
  records from the selected one via `sox -t waveaudio`. Needs Python + pycaw for
  the device list; without them the picker is empty and the system default is used.
- If normalization fails, the raw transcript is used as a fallback (graceful).
- Debug logging: set OPENCODE_VOICE_DEBUG=1 -> ~/.local/state/opencode-voice/debug.log

## Verification evidence

- Direct piper WAV -> ASR API: perfect transcription ("Hello. This is a test of
  the voice system..."), ~2 s.
- Piper synth -> sox -d playback: audible (user confirmed).
- Full plugin integration test (mock TUI + real patched stt.js): mic capture ->
  WAV assembly -> ASR -> LLM normalization -> deliverTranscription: SUCCESS.
- Mic noise floor with SteelSeries GG running: max amplitude 0.56, RMS 0.09.
- Named-device recording integration test (real registerSTT, stt.mic = fifine):
  WAV assembled from the named device (65580 bytes), no recording errors. SUCCESS.