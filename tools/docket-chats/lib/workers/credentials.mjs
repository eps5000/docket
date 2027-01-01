/**
 * DKT-451: what this PC hands a remote worker for one launch, and nothing else. Sign-ins stay in
 * their usual files here and GitHub tokens in the runner's private home; their values are known
 * secrets from the moment they are read, so that every log, record and reason masks them.
 */
import {
  open,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
  chmod,
  rename,
  stat,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { homedir as userHome } from 'node:os';
import path, { join } from 'node:path';
import { validateConfig } from '../config.mjs';
import { maskText } from './box-record.mjs';

/** Only these preset agents have a sign-in file that the runner knows how to copy. */
const PRESETS = [
  {
    package: '@agentclientprotocol/codex-acp',
    variable: 'CODEX_HOME',
    folder: '.codex',
    dir: 'codex',
    files: ['auth.json'],
    secrets: ['OPENAI_API_KEY', 'tokens.id_token', 'tokens.access_token', 'tokens.refresh_token'],
  },
  {
    package: '@agentclientprotocol/claude-agent-acp',
    variable: 'CLAUDE_CONFIG_DIR',
    folder: '.claude',
    dir: 'claude',
    files: ['.credentials.json'],
    // The file also holds MCP servers' and plugins' tokens (mcpOAuth, pluginSecrets): never those.
    only: 'claudeAiOauth',
    secrets: ['claudeAiOauth.accessToken', 'claudeAiOauth.refreshToken'],
  },
];
const PROJECT = /^[A-Z]{2,5}$/;
export const GITHUB_TOKEN = /^(github_pat_[A-Za-z0-9_]{20,255}|gh[pousr]_[A-Za-z0-9]{20,255})$/;
const tokenFolder = (home) => join(home, 'github-tokens');

const preset = (agent) =>
  PRESETS.find((one) =>
    (agent?.args || []).some(
      (arg) =>
        typeof arg === 'string' && (arg === one.package || arg.startsWith(`${one.package}@`)),
    ),
  );

/** The owner's choice for this agent in the claim answer; anything else is the machine's own. */
export function signInMethod(workspace, agentName) {
  const method = workspace?.remote_sign_in?.[agentName];
  return method === 'copy_from_this_pc' ? 'copy_from_this_pc' : 'signed_in_on_machine';
}

export async function saveToken(home, project, token) {
  if (!PROJECT.test(project) || !GITHUB_TOKEN.test(token)) throw new Error('refused');
  await mkdir(tokenFolder(home), { recursive: true, mode: 0o700 });
  const file = join(tokenFolder(home), project);
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  await chmod(file, 0o600);
}
export async function removeToken(home, project) {
  if (!PROJECT.test(project)) throw new Error('refused');
  await rm(join(tokenFolder(home), project), { force: true });
}

// Provider identifiers are also filenames and heartbeat fields. Reserve Windows device names.
const providerId = (name) =>
  typeof name === 'string' &&
  /^[a-z][a-z0-9-]{0,39}$/.test(name) &&
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9]|constructor)$/.test(name);
const validKey = (key) => typeof key === 'string' && /^[!-~]{16,4096}$/.test(key);
const providerFolder = (home) => join(home, 'provider-keys');

export async function saveProviderKey(home, provider, key) {
  if (!providerId(provider) || !validKey(key)) throw new Error('Invalid provider or key');
  const dir = providerFolder(home);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, '.' + randomUUID());
  try {
    await writeFile(temp, key, { mode: 0o600, flag: 'wx' });
    await rename(temp, join(dir, provider));
  } finally {
    await rm(temp, { force: true });
  }
}

// The task and the save command can have different working directories and drives.
// On Windows a single root separator is absolute but still depends on the current drive.
export async function providerHome(config, paths = path, read = readFile) {
  const qualified = (value) =>
    typeof value === 'string' &&
    paths.isAbsolute(value) &&
    (paths !== path.win32 || paths.parse(value).root.length > 1);
  if (!qualified(config)) throw new Error('Invalid runner config path');
  const { home } = validateConfig(JSON.parse(await read(config, 'utf8')));
  if (!qualified(home)) throw new Error('Invalid runner home');
  return home;
}

// manage.ps1 pipes one hidden entry. No input or filesystem errors reach the terminal.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , config, provider] = process.argv;
    if (process.stdin.isTTY || process.argv.length !== 4) throw new Error();
    const home = await providerHome(config);
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    await saveProviderKey(home, provider, input.replace(/\r?\n$/, ''));
    console.log('Provider key saved for ' + provider + '.');
  } catch {
    console.error('Provider key not saved. Check the provider name and key.');
    process.exitCode = 1;
  }
}

export function createCredentials({ home, env = process.env, homedir = userHome() }) {
  const known = new Set();
  const learn = (value) => {
    if (typeof value === 'string' && value.trim().length >= 16) known.add(value.trim());
  };
  const refuse = (reason) => Object.assign(new Error(reason), { startReason: reason });
  let saved; // undefined until read: unknown, not "none"
  let savedAt = -Infinity;
  let reading = null;
  // saveProviderKey replaces the file atomically. Attribute a late HTTP response
  // only to the open file it used, even if another key now occupies the path.
  const acceptance = new Map();
  const version = (file) => [file.dev, file.ino, file.mtimeMs, file.birthtimeMs].join(':');
  let providers;
  let checkedAt = -Infinity;
  let checking = false;
  return {
    async readProviderKey(provider, observation) {
      if (!providerId(provider)) return null;
      const file = await open(join(providerFolder(home), provider), 'r').catch(() => null);
      if (!file) return null;
      try {
        const key = await file.readFile('utf8');
        if (!validKey(key)) return null;
        learn(key);
        if (observation) {
          const saved = version(await file.stat());
          observation.record = async (accepted) => {
            const current = await stat(join(providerFolder(home), provider)).catch(() => null);
            if (!current || version(current) !== saved) return;
            acceptance.set(provider, { saved, accepted });
            checkedAt = -Infinity;
          };
        }
        return key;
      } catch {
        return null;
      } finally {
        await file.close();
      }
    },
    async providerKeyStatus() {
      const dir = providerFolder(home);
      const names = await readdir(dir).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const status = {};
      for (const name of names.filter(providerId).sort()) {
        const file = await stat(join(dir, name));
        if (!file.isFile()) continue;
        const fact = acceptance.get(name);
        status[name] = {
          saved_at: file.mtime.toISOString(),
          ...(fact?.saved === version(file) && { accepted: fact.accepted }),
        };
      }
      return status;
    },
    providerKeyStatusNow() {
      if (!checking && Date.now() - checkedAt >= 30000) {
        checking = true;
        this.providerKeyStatus()
          .then((value) => {
            providers = value;
          })
          .catch(() => {})
          .finally(() => {
            checkedAt = Date.now();
            checking = false;
          });
      }
      return providers;
    },
    addKnownSecret: learn,
    known: () => [...known],
    mask: (text) => maskText(String(text), [...known]),
    /** The projects with a saved token: their keys, never a value. */
    async savedProjects() {
      const names = await readdir(tokenFolder(home)).catch(() => []);
      const saved = [];
      for (const name of names.filter((one) => PROJECT.test(one)).sort())
        if (await this.token(name)) saved.push(name);
      return saved;
    },
    /** The last list read, for a heartbeat: it never waits for the disk; a new read starts behind it. */
    savedProjectsNow() {
      if (!reading && Date.now() - savedAt >= 30_000)
        reading = this.savedProjects()
          .then((list) => ((saved = list), (savedAt = Date.now())))
          .catch(() => {})
          .finally(() => (reading = null));
      return saved;
    },
    async token(project) {
      if (!PROJECT.test(project || '')) return null;
      const text = await readFile(join(tokenFolder(home), project), 'utf8').catch(() => '');
      const token = text.trim();
      if (!GITHUB_TOKEN.test(token)) return null;
      learn(token);
      return token;
    },
    /** This PC's sign-in of a preset agent, as files for its private folder on the machine. */
    async signIn(agent) {
      const known = preset(agent);
      if (!known)
        throw refuse(
          `The runner can't copy the sign-in of ${agent?.name}. Choose Signed in on that machine for it.`,
        );
      const folder =
        agent.env?.[known.variable] || env[known.variable] || join(homedir, known.folder);
      const missing = () =>
        refuse(
          `${agent.name} has no sign-in file on this PC to copy. Sign in on this PC, or choose Signed in on that machine.`,
        );
      const files = {};
      for (const name of known.files) {
        let text = await readFile(join(folder, name), 'utf8').catch(() => {
          throw missing();
        });
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          // Not JSON: the whole text is still a known secret.
        }
        if (known.only) {
          if (!json?.[known.only]) throw missing();
          json = { [known.only]: json[known.only] };
          text = JSON.stringify(json);
        }
        learn(text);
        // The secret fields only: ids and times would mask plain text and refuse box records.
        for (const at of known.secrets) learn(at.split('.').reduce((one, key) => one?.[key], json));
        files[name] = Buffer.from(text).toString('base64');
      }
      return { variable: known.variable, dir: known.dir, files };
    },
  };
}
