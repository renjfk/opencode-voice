import assert from "node:assert/strict";
import test from "node:test";

import { killChild, resolveApiKey } from "../lib/util.js";

test("resolveApiKey prefers the env var, then falls back to the direct key", () => {
  const name = "OPENCODE_VOICE_TEST_KEY";
  const saved = process.env[name];
  try {
    process.env[name] = "from-env";
    assert.equal(resolveApiKey(name, "direct"), "from-env");
    assert.equal(resolveApiKey("OPENCODE_VOICE_TEST_MISSING", "direct"), "direct");
    assert.equal(resolveApiKey(null, "direct"), "direct");
    delete process.env[name];
    assert.equal(resolveApiKey(name, "direct"), "direct");
    assert.equal(resolveApiKey(name, null), null);
    assert.equal(resolveApiKey(null, null), null);
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
});

test("killChild invokes proc.kill and never throws", () => {
  const calls = [];
  killChild({ kill: (sig) => calls.push(sig) });
  killChild({ kill: (sig) => calls.push(sig) }, "SIGINT");
  assert.equal(calls.length, 2);
  // A child whose kill throws (e.g. already exited) must not propagate.
  killChild({
    kill() {
      throw new Error("boom");
    },
  });
});