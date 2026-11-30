/** Durable host-side updater journal. It survives Docket's database rollback. */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export function stateFile(cfg) {
  return join(cfg.stateDir, 'updater-state.json');
}

export function stopFile(cfg) {
  return join(cfg.stateDir, 'updater.stop');
}

export function requestUpdaterStop(cfg) {
  mkdirSync(cfg.stateDir, { recursive: true });
  writeFileSync(stopFile(cfg), String(Date.now()), { mode: 0o600 });
}

export function clearUpdaterStop(cfg) {
  if (existsSync(stopFile(cfg))) unlinkSync(stopFile(cfg));
}

export function updaterStopRequested(cfg) {
  return existsSync(stopFile(cfg));
}

export function readState(cfg) {
  try {
    const state = JSON.parse(readFileSync(stateFile(cfg), 'utf8'));
    if (
      state.format !== 1 ||
      !Array.isArray(state.reports) ||
      !state.id ||
      !state.version ||
      (state.history !== undefined && !Array.isArray(state.history))
    )
      throw new Error('invalid updater state');
    return state;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export function saveState(cfg, state) {
  mkdirSync(cfg.stateDir, { recursive: true });
  const target = stateFile(cfg);
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ format: 1, ...state }), { mode: 0o600 });
  renameSync(tmp, target);
}

/** One host updater process per state directory, including across service restarts. */
export function acquireUpdaterLock(cfg) {
  mkdirSync(cfg.stateDir, { recursive: true });
  const path = join(cfg.stateDir, 'updater.lock');
  const create = () => {
    const fd = openSync(path, 'wx', 0o600);
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
  };
  try {
    create();
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const pid = Number(readFileSync(path, 'utf8'));
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        throw new Error(`updater already runs as process ${pid}`);
      } catch (probe) {
        if (probe.code !== 'ESRCH') throw probe;
      }
    }
    if (existsSync(path)) unlinkSync(path);
    create();
  }
  return () => {
    if (existsSync(path) && Number(readFileSync(path, 'utf8')) === process.pid) unlinkSync(path);
  };
}
