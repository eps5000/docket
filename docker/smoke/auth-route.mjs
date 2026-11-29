import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PILOT_MCP_URL = 'http://127.0.0.2:7421/mcp';
export const SURFACES = ['codex', 'claude', 'orca-codex', 'orca-claude'];
export const TASK_DIRECTORIES = ['home', 'roaming', 'local', 'temp', 'codex', 'claude'];

const DEFAULT_FILES = {
  codex_config: ['.codex', 'config.toml'],
  codex_auth: ['.codex', 'auth.json'],
  claude_state: ['.claude.json'],
  claude_auth: ['.claude', '.credentials.json'],
  claude_settings: ['.claude', 'settings.json'],
};
const PROJECT_FILES = {
  project_mcp: ['.mcp.json'],
  project_codex: ['.codex', 'config.toml'],
  project_claude: ['.claude', 'settings.json'],
  project_claude_local: ['.claude', 'settings.local.json'],
};

function sameOrInside(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function normalized(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export async function validateRoute({ surface, profile, projectRoot, userHome, mcpUrl }) {
  if (!SURFACES.includes(surface)) throw new Error('STOP_SURFACE_UNKNOWN');
  if (mcpUrl !== PILOT_MCP_URL) throw new Error('STOP_DISPOSABLE_MCP_ROUTE');
  if (
    typeof profile !== 'string' ||
    typeof projectRoot !== 'string' ||
    typeof userHome !== 'string' ||
    !path.isAbsolute(profile)
  )
    throw new Error('STOP_PROFILE_NOT_ABSOLUTE');
  const profileStat = await lstat(profile).catch((error) => {
    if (error.code === 'ENOENT') throw new Error('STOP_PROFILE_ABSENT');
    throw error;
  });
  if (!profileStat.isDirectory() || profileStat.isSymbolicLink())
    throw new Error('STOP_PROFILE_UNSAFE');
  const realProfile = normalized(await realpath(profile));
  const realProject = normalized(await realpath(projectRoot));
  const realHome = normalized(await realpath(userHome));
  if (
    sameOrInside(realProfile, realProject) ||
    sameOrInside(realProject, realProfile) ||
    sameOrInside(realHome, realProfile) ||
    sameOrInside(realProfile, path.join(realHome, '.codex')) ||
    sameOrInside(realProfile, path.join(realHome, '.claude')) ||
    realProfile === path.join(realHome, '.claude.json')
  ) {
    throw new Error('STOP_PROFILE_OVERLAP');
  }
  return { surface, profile: realProfile, mcpUrl };
}

/** Read-only gate shared by empty preflight and the exact postwrite config check. */
async function inspectTaskLayout({ route, projectRoot, userHome, allowedClaudeMcpHash }) {
  if (!route) throw new Error('STOP_TASK_LAYOUT_ROUTE');
  const checked = await validateRoute({
    surface: route.surface,
    profile: route.profile,
    projectRoot,
    userHome,
    mcpUrl: route.mcpUrl,
  });
  const rootEntries = await readdir(checked.profile).catch(() => {
    throw new Error('STOP_TASK_DIRECTORY_UNREADABLE');
  });
  if (rootEntries.some((entry) => !TASK_DIRECTORIES.includes(entry)))
    throw new Error('STOP_TASK_PROFILE_CONTENTS');
  const directories = {};
  for (const name of TASK_DIRECTORIES) {
    const expected = path.join(checked.profile, name);
    const stat = await lstat(expected).catch((error) => {
      if (error.code === 'ENOENT') throw new Error('STOP_TASK_DIRECTORY_ABSENT');
      throw error;
    });
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('STOP_TASK_DIRECTORY_UNSAFE');
    const actual = normalized(await realpath(expected));
    if (actual !== normalized(expected)) throw new Error('STOP_TASK_DIRECTORY_UNSAFE');
    const entries = await readdir(expected).catch(() => {
      throw new Error('STOP_TASK_DIRECTORY_UNREADABLE');
    });
    if (name === 'claude' && allowedClaudeMcpHash) {
      if (entries.length !== 1 || entries[0] !== 'mcp.json')
        throw new Error('STOP_TASK_MCP_CONFIG_MISMATCH');
      const filename = path.join(expected, 'mcp.json');
      const observed = await fileDigest(filename);
      if (observed.presence !== 'file' || observed.sha256 !== allowedClaudeMcpHash)
        throw new Error('STOP_TASK_MCP_CONFIG_MISMATCH');
      const realFile = normalized(
        await realpath(filename).catch(() => {
          throw new Error('STOP_TASK_MCP_CONFIG_MISMATCH');
        }),
      );
      const realDirectoryAfter = normalized(
        await realpath(expected).catch(() => {
          throw new Error('STOP_TASK_MCP_CONFIG_MISMATCH');
        }),
      );
      if (realFile !== normalized(filename) || realDirectoryAfter !== actual)
        throw new Error('STOP_TASK_MCP_CONFIG_MISMATCH');
    } else if (entries.length !== 0) {
      throw new Error('STOP_TASK_DIRECTORY_NOT_EMPTY');
    }
    directories[name] = actual;
  }
  return { route: checked, directories };
}

/** Read-only pre-issue gate: every task directory must still be empty. */
export async function validateTaskLayout({ route, projectRoot, userHome }) {
  return (await inspectTaskLayout({ route, projectRoot, userHome })).directories;
}

async function fileDigest(filename) {
  const stat = await lstat(filename).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (stat === null) return { presence: 'absent' };
  if (!stat.isFile() || stat.isSymbolicLink()) return { presence: 'unsafe' };
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  const after = await lstat(filename);
  if (
    !after.isFile() ||
    after.isSymbolicLink() ||
    after.size !== stat.size ||
    after.mtimeMs !== stat.mtimeMs
  ) {
    throw new Error('STOP_HASH_TARGET_CHANGED');
  }
  return {
    presence: 'file',
    sha256: hash.digest('hex'),
    bytes: stat.size,
    modified_ms: stat.mtimeMs,
  };
}

export async function hashOnlySnapshot({ userHome, projectRoot }) {
  const result = {};
  for (const [label, segments] of Object.entries(DEFAULT_FILES)) {
    result[label] = await fileDigest(path.join(userHome, ...segments));
  }
  for (const [label, segments] of Object.entries(PROJECT_FILES)) {
    result[label] = await fileDigest(path.join(projectRoot, ...segments));
  }
  return result;
}

export function changedLabels(before, after) {
  return Object.keys(before).filter(
    (label) => JSON.stringify(before[label]) !== JSON.stringify(after[label]),
  );
}

export function assertNoDrift(before, after) {
  const changed = changedLabels(before, after);
  if (changed.length > 0) {
    const error = new Error('STOP_DEFAULT_OR_PROJECT_DRIFT');
    error.changedLabels = changed;
    throw error;
  }
}

/** Pure validation of action-time Docker inspect data; it never runs Docker or removes a resource. */
export function assessDisposable({ pilot, live, dev, volumeUsers }) {
  if (!pilot || !live || !dev || !Array.isArray(volumeUsers))
    throw new Error('STOP_RESOURCE_UNKNOWN');
  const ids = [pilot.id, live.id, dev.id];
  if (ids.some((id) => !/^[a-f0-9]{64}$/.test(id)) || new Set(ids).size !== 3) {
    throw new Error('STOP_RESOURCE_IDENTITY');
  }
  if (
    pilot.address !== '127.0.0.2:7421' ||
    live.address !== '127.0.0.1:7420' ||
    dev.address !== '127.0.0.1:7421' ||
    pilot.seed !== 'sample' ||
    pilot.health !== 'healthy' ||
    live.health !== 'healthy' ||
    dev.health !== 'healthy'
  ) {
    throw new Error('STOP_RESOURCE_ROUTE');
  }
  if (
    !/^dkt[0-9]+-[a-z0-9-]+$/.test(pilot.containerName) ||
    !/^dkt[0-9]+-[a-z0-9-]+$/.test(pilot.volume) ||
    !Array.isArray(pilot.mounts) ||
    pilot.mounts.length !== 1 ||
    pilot.mounts[0] !== pilot.volume ||
    pilot.mountTarget !== '/data' ||
    live.mounts?.includes(pilot.volume) ||
    dev.mounts?.includes(pilot.volume) ||
    volumeUsers.length !== 1 ||
    volumeUsers[0] !== pilot.id
  ) {
    throw new Error('STOP_RESOURCE_OWNERSHIP');
  }
  return { decision: 'IDENTITY_CANDIDATE', containerId: pilot.id, volume: pilot.volume };
}

/** Recheck the exact captured identities before any separately authorized release. */
export function assessExactRelease({ captured, current }) {
  const first = assessDisposable(captured);
  const second = assessDisposable(current);
  if (
    first.containerId !== second.containerId ||
    first.volume !== second.volume ||
    captured.pilot.containerName !== current.pilot.containerName ||
    captured.live.id !== current.live.id ||
    captured.dev.id !== current.dev.id
  ) {
    throw new Error('STOP_RESOURCE_RELEASE_IDENTITY');
  }
  return {
    decision: 'RELEASE_CANDIDATE_ONLY',
    containerId: first.containerId,
    volume: first.volume,
  };
}

const CLIENT_KEY_NAMES = [
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
];

/** Intent for installed clients; no process is launched and no credential is accepted. */
export function nativeContainmentCandidate({ surface, mcpUrl, profile }) {
  if (!SURFACES.includes(surface)) throw new Error('STOP_SURFACE_UNKNOWN');
  if (mcpUrl !== PILOT_MCP_URL) throw new Error('STOP_DISPOSABLE_MCP_ROUTE');
  if (typeof profile !== 'string' || !path.isAbsolute(profile))
    throw new Error('STOP_PROFILE_NOT_ABSOLUTE');
  const client = surface.endsWith('codex') || surface === 'codex' ? 'codex' : 'claude';
  if (client === 'codex') {
    return {
      client,
      mcpServers: { docket: { url: PILOT_MCP_URL, required: true } },
      shellEnvironmentPolicy: {
        inherit: 'core',
        ignore_default_excludes: false,
        filters: Object.fromEntries(CLIENT_KEY_NAMES.map((name) => [name, 'exclude'])),
      },
      gates: [
        'installed-version-review',
        'task-only-identity',
        'managed-hook-notify-stdio-review',
        'native-subprocess-canaries',
      ],
    };
  }
  const mcpConfigPath = path.join(profile, 'claude', 'mcp.json');
  return {
    client,
    mcpServers: { docket: { type: 'http', url: PILOT_MCP_URL } },
    flags: ['--restricted', '--tools', '', '--strict-mcp-config', '--mcp-config', mcpConfigPath],
    environment: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' },
    gates: [
      'version-at-least-2.1.251',
      'task-only-mcp-config',
      'managed-hook-helper-review',
      'native-subprocess-canaries',
    ],
  };
}

/** Hash-only check after the approved launcher writes the exact task-only HTTP config. */
export async function verifyTaskMcpConfig({ policy, route, projectRoot, userHome }) {
  if (route?.surface !== 'claude' && route?.surface !== 'orca-claude')
    throw new Error('STOP_CLAUDE_MCP_CONFIG');
  const expectedServers = { docket: { type: 'http', url: PILOT_MCP_URL } };
  const expectedBytes = JSON.stringify({ mcpServers: expectedServers });
  const expectedHash = createHash('sha256').update(expectedBytes).digest('hex');
  const checked = await inspectTaskLayout({
    route,
    projectRoot,
    userHome,
    allowedClaudeMcpHash: expectedHash,
  });
  const expectedPolicy = nativeContainmentCandidate({
    surface: checked.route.surface,
    mcpUrl: checked.route.mcpUrl,
    profile: checked.route.profile,
  });
  if (JSON.stringify(policy) !== JSON.stringify(expectedPolicy))
    throw new Error('STOP_NATIVE_POLICY_MISMATCH');
  return { decision: 'CONFIG_CANDIDATE_ONLY', sha256: expectedHash };
}

/** Bounded synthetic evidence only; caller-supplied observations are never runtime proof. */
export function assessSyntheticCanary({ surface, profile, policy, observed }) {
  const expected = nativeContainmentCandidate({ surface, mcpUrl: PILOT_MCP_URL, profile });
  if (JSON.stringify(policy) !== JSON.stringify(expected))
    throw new Error('STOP_NATIVE_POLICY_MISMATCH');
  if (
    !observed ||
    observed.mcpUrl !== PILOT_MCP_URL ||
    observed.unfilteredChildCredential !== true ||
    observed.childCredential === true ||
    observed.childCredential !== false
  ) {
    throw new Error('STOP_NATIVE_CANARY');
  }
  if (
    observed.hookCredential !== false ||
    observed.helperCredential !== false ||
    observed.notifyCredential !== false ||
    observed.stdioMcpCredential !== false
  ) {
    throw new Error('STOP_NATIVE_SUBPROCESS_POLICY');
  }
  if (
    expected.client === 'claude' &&
    (observed.shellTool !== false ||
      observed.codeTool !== false ||
      observed.fileTool !== false ||
      observed.extraMcp !== false)
  ) {
    throw new Error('STOP_CLAUDE_TOOL_POLICY');
  }
  return { decision: 'SYNTHETIC_CANDIDATE_ONLY', surface };
}

/** No synthetic attestation may authorize a real Orca Dispatch. */
export function assessOrcaDispatchBinding({ surface, expected, observed, mode }) {
  if (surface !== 'orca-codex' && surface !== 'orca-claude') throw new Error('STOP_ORCA_SURFACE');
  if (mode !== 'synthetic') throw new Error('STOP_ORCA_DISPATCH_BINDING_UNPROVEN');
  if (
    !expected?.dispatchId ||
    !expected?.terminalHandle ||
    observed?.dispatchId !== expected.dispatchId ||
    observed?.terminalHandle !== expected.terminalHandle ||
    observed?.taskEnvironmentCanary !== true ||
    observed?.toolPolicyCanary !== true
  ) {
    throw new Error('STOP_ORCA_DISPATCH_BINDING_UNPROVEN');
  }
  return { decision: 'SYNTHETIC_BINDING_CANDIDATE_ONLY', surface };
}

/** Candidate evidence only. Presence never proves ownership, permission, or a valid login. */
export function authCandidates(surface, env) {
  const names =
    surface.endsWith('codex') || surface === 'codex'
      ? [
          'OPENAI_API_KEY',
          'CODEX_API_KEY',
          'CODEX_ACCESS_TOKEN',
          'OPENAI_IDENTITY_TOKEN_FILE',
          'OPENAI_FEDERATION_RULE_ID',
        ]
      : [
          'ANTHROPIC_API_KEY',
          'ANTHROPIC_AUTH_TOKEN',
          'CLAUDE_CODE_OAUTH_TOKEN',
          'ANTHROPIC_PROFILE',
          'ANTHROPIC_FEDERATION_RULE_ID',
          'ANTHROPIC_ORGANIZATION_ID',
          'ANTHROPIC_IDENTITY_TOKEN_FILE',
          'CLAUDE_CODE_USE_BEDROCK',
          'CLAUDE_CODE_USE_VERTEX',
          'CLAUDE_CODE_USE_FOUNDRY',
        ];
  return names.filter((name) => Object.hasOwn(env, name));
}

/** No credential environment variable crosses this boundary. Only a reviewed provider may add one later. */
export function fixtureEnvironment({ surface, profile, mcpUrl, parentEnv }) {
  if (!SURFACES.includes(surface) || mcpUrl !== PILOT_MCP_URL)
    throw new Error('STOP_DISPOSABLE_MCP_ROUTE');
  const env = {};
  for (const name of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'ComSpec']) {
    if (Object.hasOwn(parentEnv, name)) env[name] = parentEnv[name];
  }
  env.HOME = path.join(profile, 'home');
  env.USERPROFILE = env.HOME;
  env.APPDATA = path.join(profile, 'roaming');
  env.LOCALAPPDATA = path.join(profile, 'local');
  env.TMP = path.join(profile, 'temp');
  env.TEMP = env.TMP;
  env.TMPDIR = env.TMP;
  env.XDG_CONFIG_HOME = path.join(profile, 'home', '.config');
  env.XDG_CACHE_HOME = path.join(profile, 'home', '.cache');
  env.XDG_STATE_HOME = path.join(profile, 'home', '.local', 'state');
  env.CODEX_HOME = path.join(profile, 'codex');
  env.CLAUDE_CONFIG_DIR = path.join(profile, 'claude');
  if (surface === 'claude' || surface === 'orca-claude') {
    env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = '1';
  }
  env.DOCKET_URL = 'http://127.0.0.2:7421';
  env.DOCKET_MCP_URL = mcpUrl;
  return env;
}

/** Fake tool-child policy model only. Real CLI descendants need native enforcement and review. */
export function fakeToolEnvironment(clientEnv) {
  if (
    clientEnv.DOCKET_MCP_URL !== PILOT_MCP_URL ||
    clientEnv.DOCKET_URL !== 'http://127.0.0.2:7421'
  ) {
    throw new Error('STOP_DISPOSABLE_MCP_ROUTE');
  }
  const env = {};
  for (const name of [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'WINDIR',
    'ComSpec',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'TMP',
    'TEMP',
    'TMPDIR',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_STATE_HOME',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'DOCKET_URL',
    'DOCKET_MCP_URL',
  ]) {
    if (Object.hasOwn(clientEnv, name)) env[name] = clientEnv[name];
  }
  // Only the documented CLAUDE_CONFIG_DIR removal is represented here; real scrub needs a native canary.
  if (clientEnv.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB === '1') delete env.CLAUDE_CONFIG_DIR;
  return env;
}

/** Test-only execution seam: accepts Node itself and never exposes child output. */
export async function runFakeClient({ script, env, timeoutMs = 3000 }) {
  if (!path.isAbsolute(script) || !script.endsWith('.mjs')) throw new Error('STOP_FIXTURE_PATH');
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env,
      stdio: 'ignore',
      windowsHide: true,
      signal: AbortSignal.timeout(timeoutMs),
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
}

/** Fake Node child only; compare hashes even when the child exits nonzero. */
export async function runGuardedFakeClient({ script, env, userHome, projectRoot }) {
  const before = await hashOnlySnapshot({ userHome, projectRoot });
  let exitCode;
  try {
    exitCode = await runFakeClient({ script, env });
  } finally {
    const after = await hashOnlySnapshot({ userHome, projectRoot });
    assertNoDrift(before, after);
  }
  return exitCode;
}

function argumentsOf(argv) {
  if (argv[0] !== 'preflight') throw new Error('STOP_COMMAND_UNKNOWN');
  const result = {};
  for (let i = 1; i < argv.length; i += 2) {
    if (!argv[i]?.startsWith('--') || !argv[i + 1]) throw new Error('STOP_ARGUMENTS');
    const key = argv[i].slice(2);
    if (!['surface', 'profile', 'mcp-url'].includes(key) || Object.hasOwn(result, key)) {
      throw new Error('STOP_ARGUMENTS');
    }
    result[key] = argv[i + 1];
  }
  if (!result.surface || !result.profile || !result['mcp-url']) throw new Error('STOP_ARGUMENTS');
  return result;
}

export async function preflight(
  argv,
  { userHome = homedir(), projectRoot = process.cwd(), env = process.env } = {},
) {
  const args = argumentsOf(argv);
  const route = await validateRoute({
    surface: args.surface,
    profile: args.profile,
    projectRoot,
    userHome,
    mcpUrl: args['mcp-url'],
  });
  await validateTaskLayout({ route, projectRoot, userHome });
  const hashes = await hashOnlySnapshot({ userHome, projectRoot });
  return {
    decision: 'STOP',
    reason: 'AUTH_SOURCE_AND_STARTUP_NOT_INDEPENDENTLY_REVIEWED',
    surface: route.surface,
    mcp_url: route.mcpUrl,
    auth_candidate_names: authCandidates(route.surface, env),
    hashes,
    client_invoked: false,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await preflight(process.argv.slice(2));
    console.log(JSON.stringify(result));
    process.exitCode = 2;
  } catch (error) {
    console.error(error.message?.startsWith('STOP_') ? error.message : 'STOP_PREFLIGHT_ERROR');
    process.exitCode = 2;
  }
}
