// Shared helpers used across the STT and TTS modules.

/**
 * Resolve an API key: environment variable first (the documented mechanism),
 * then a direct key option. On Windows the host process may predate an env var
 * set with `setx` (a terminal keeps the environment it was launched with),
 * which would silently 401 — hence the direct-key fallback.
 *
 * @param {string | null | undefined} envVarName - name of the env var holding the key
 * @param {string | null | undefined} directKey - fallback key given directly in options
 * @returns {string | null}
 */
export function resolveApiKey(envVarName, directKey) {
  return (envVarName && process.env[envVarName]) || directKey || null;
}

/**
 * Terminate a child process, platform-aware. Windows has no signal support, so
 * `.kill()` (which terminates the process) is used there; elsewhere the given
 * signal is sent (default SIGKILL).
 *
 * @param {import("node:child_process").ChildProcess} proc
 * @param {string} [signal="SIGKILL"] - signal for non-Windows platforms
 */
export function killChild(proc, signal = "SIGKILL") {
  try {
    if (process.platform === "win32") proc.kill();
    else proc.kill(signal);
  } catch {}
}