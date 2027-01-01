#!/bin/sh
# Install Telegram TinyASR on this machine and build the plugin's harness.
#
# Clones dkaraush/tinyasr, builds libtinyasr.a with cargo, compiles
# src/stt/tinyasr_harness.c against it, and downloads the vi + en model packs
# (plus Silero VAD, tinylid and tinypar) from Hugging Face. Everything lands
# in ~/.local/share/opencode-voice/tinyasr/ (override with TINYASR_HOME).
# Re-running is safe: existing unpacked models are kept.
set -eu

ROOT=${TINYASR_HOME:-"$HOME/.local/share/opencode-voice/tinyasr"}
SRC="$ROOT/src/tinyasr-upstream"
MODELS="$ROOT/models"
BIN="$ROOT/tinyasr-transcribe"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
HARNESS="$SCRIPT_DIR/../src/stt/tinyasr_harness.c"
HF="https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models"

command -v cargo >/dev/null || { echo "cargo not found — install Rust first (https://rustup.rs)" >&2; exit 1; }
command -v cc >/dev/null || { echo "cc not found — install Xcode Command Line Tools" >&2; exit 1; }
command -v curl >/dev/null || { echo "curl not found" >&2; exit 1; }
command -v gunzip >/dev/null || { echo "gunzip not found" >&2; exit 1; }
[ -f "$HARNESS" ] || { echo "harness source not found at $HARNESS" >&2; exit 1; }

mkdir -p "$ROOT" "$MODELS"

if [ ! -d "$SRC/.git" ]; then
  echo "Cloning dkaraush/tinyasr..."
  git clone --depth 1 https://github.com/dkaraush/tinyasr.git "$SRC"
else
  echo "Updating dkaraush/tinyasr..."
  git -C "$SRC" pull --ff-only --quiet
fi
git -C "$SRC" rev-parse HEAD > "$ROOT/upstream.rev"

echo "Building libtinyasr (cargo)..."
(cd "$SRC" && cargo build --release --features c-api)

EXTRA=""
case "$(uname -s)" in
  Linux) EXTRA="-ldl" ;;
esac
echo "Compiling harness..."
# shellcheck disable=SC2086
cc -O2 -I"$SRC/include" "$HARNESS" "$SRC/target/release/libtinyasr.a" \
  -o "$BIN.tmp" -lm -lpthread $EXTRA
mv "$BIN.tmp" "$BIN"
chmod +x "$BIN"

for f in vi.tzf.gz en-ru-uk.tzf.gz silero_vad.onnx.gz tinylid.bin.gz tinypar.tpar.gz; do
  out="$MODELS/${f%.gz}"
  if [ -s "$out" ]; then
    echo "model present: $out"
    continue
  fi
  echo "Downloading ${f}..."
  curl -fsSL "$HF/$f" | gunzip -c > "$out.tmp"
  mv "$out.tmp" "$out"
done

echo "TinyASR installed:"
echo "  binary: $BIN (lib version $("$BIN" version))"
echo "  models: $MODELS"
echo "Now pick 'TinyASR (vi + en)' in /stt-engine (restart the voice node if it is running)."
