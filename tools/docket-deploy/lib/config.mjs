/**
 * Host settings (FR-003). Gates protect the host, so they live in a host file and
 * work while Docket is down. Every key has a default; the file overrides any of
 * them; `config` prints each effective value and where it came from.
 */
import { join } from 'node:path';

const WINDOWS_HEAVY = [
  'dotnet',
  'MSBuild',
  'VBCSCompiler',
  'chrome-headless-shell',
  'chrome --headless',
];

export function defaults(platform, env) {
  return {
    composeDir: null,
    composeFiles: ['compose.yaml', 'compose.override.yaml'],
    overrideFile: 'compose.override.yaml',
    service: 'docket',
    container: 'docket',
    volume: 'docket-data',
    url: 'http://127.0.0.1:7420',
    updaterCredential: '',
    expectedContainers: ['docket'],
    requiredMounts: ['/host-code'],
    imageRepo: 'ghcr.io/eps5000/docket',
    githubRepo: 'eps5000/docket',
    includePrereleases: false,
    branch: 'main',
    devStage: 'required',
    devContainer: 'docket-dev',
    devVolume: 'docket-dev-data',
    devPort: 7421,
    devEnv: {},
    minFreeRamGiB: 1.5,
    heavyProcesses: platform === 'win32' ? WINDOWS_HEAVY : [],
    runsRule: 'quiet',
    quietWaitMinutes: 30,
    agentWriteWindowS: 30,
    readyTimeoutS: 90,
    devReadyTimeoutS: 120,
    itemsTolerance: 5,
    requiredTools: ['get_digest', 'propose_resolution'],
    watchSeconds: 180,
    stateDir: defaultHome(platform, env),
  };
}

export function defaultHome(platform, env) {
  if (platform === 'win32') {
    return join(
      env.LOCALAPPDATA || join(env.USERPROFILE || '.', 'AppData', 'Local'),
      'docket-deploy',
    );
  }
  return join(env.XDG_CONFIG_HOME || join(env.HOME || '.', '.config'), 'docket-deploy');
}

export const defaultConfigPath = (platform, env) =>
  env.DOCKET_DEPLOY_CONFIG || join(defaultHome(platform, env), 'config.json');

const ENUMS = { devStage: ['required', 'skip'], runsRule: ['quiet', 'live'] };

function checkType(key, value, def) {
  if (ENUMS[key])
    return ENUMS[key].includes(value) ? null : `must be one of ${ENUMS[key].join(', ')}`;
  if (def === null) return typeof value === 'string' && value ? null : 'must be a non-empty string';
  if (Array.isArray(def)) {
    return Array.isArray(value) && value.every((v) => typeof v === 'string')
      ? null
      : 'must be a list of strings';
  }
  if (typeof def === 'object') {
    return value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.values(value).every((v) => typeof v === 'string')
      ? null
      : 'must be an object of strings';
  }
  if (typeof def === 'number')
    return Number.isFinite(value) && value >= 0 ? null : 'must be a number ≥ 0';
  return typeof value === typeof def ? null : `must be a ${typeof def}`;
}

/**
 * Load the effective settings. Returns `{ values, sources, path, errors }`; a
 * missing file is fine (all defaults), an unreadable or invalid one is an error,
 * and any error holds a deploy.
 */
export function loadConfig(sys, { path } = {}) {
  const file = path || defaultConfigPath(sys.platform, sys.env);
  const values = defaults(sys.platform, sys.env);
  const sources = Object.fromEntries(Object.keys(values).map((k) => [k, 'default']));
  const errors = [];
  let raw = null;
  try {
    raw = sys.readFile(file).toString('utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT' || path)
      errors.push(`config file ${file} can't be read (${err?.code ?? err})`);
  }
  if (raw !== null) {
    let parsed;
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      errors.push(`config file ${file} is not valid JSON`);
    }
    if (parsed && typeof parsed === 'object') {
      for (const [key, value] of Object.entries(parsed)) {
        if (key.startsWith('$') || key.startsWith('//')) continue;
        if (!(key in values)) {
          errors.push(`unknown setting "${key}"`);
          continue;
        }
        const bad = checkType(key, value, values[key]);
        if (bad) errors.push(`setting "${key}" ${bad}`);
        else {
          values[key] = value;
          sources[key] = `file ${file}`;
        }
      }
    }
  }
  // The dev copy must never be production.
  const namedVolume = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
  if (!namedVolume.test(values.volume))
    errors.push('volume must name a Docker volume, not a host path, socket or pipe');
  if (!namedVolume.test(values.devVolume))
    errors.push('devVolume must name a Docker volume, not a host path, socket or pipe');
  if (values.devContainer === values.container)
    errors.push('devContainer must differ from container');
  if (values.devVolume === values.volume) errors.push('devVolume must differ from volume');
  if (String(values.url).endsWith(`:${values.devPort}`))
    errors.push('devPort must differ from the url port');
  return { values, sources, path: file, errors };
}

/** Lines for `docket-deploy config`. */
export function describeConfig({ values, sources, path, errors }) {
  const lines = [`config file: ${path}`];
  for (const key of Object.keys(values)) {
    const shown =
      key === 'updaterCredential' && values[key] ? '<configured>' : JSON.stringify(values[key]);
    lines.push(`${key} = ${shown}  (${sources[key]})`);
  }
  for (const e of errors) lines.push(`ERROR: ${e}`);
  return lines;
}
