// The launcher (architecture §6): systemd runs it with its own Node runtime. It starts the current
// server version, and rolls back a newly installed one that never gets ready.
import {
  DEFAULT_READY_TIMEOUT_MS,
  runLauncher,
  START_ATTEMPTS,
  STOP_GRACE_MS,
} from './launcher.ts';

const env = process.env;

function positiveInteger(name: string, fallback: number): number {
  const value = env[name];
  if (!value) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`${name} must be a positive integer, not ${value}`);
  }
  return number;
}

const controller = new AbortController();
process.once('SIGTERM', () => controller.abort());
process.once('SIGINT', () => controller.abort());

try {
  process.exitCode = await runLauncher({
    installDir: env.MOTOSERVICE_INSTALL_DIR || '/opt/motoservice',
    dataDir: env.MOTOSERVICE_DATA_DIR || '/var/lib/motoservice',
    configFile: env.MOTOSERVICE_CONFIG || '/etc/motoservice/config.json',
    readyTimeoutMs: positiveInteger('MOTOSERVICE_READY_TIMEOUT_MS', DEFAULT_READY_TIMEOUT_MS),
    attempts: START_ATTEMPTS,
    stopGraceMs: STOP_GRACE_MS,
    signal: controller.signal,
    log: (message) => console.log(`[launcher] ${message}`),
  });
} catch (error) {
  console.error('[launcher] MotoService cannot start:', error);
  process.exitCode = 1;
}
