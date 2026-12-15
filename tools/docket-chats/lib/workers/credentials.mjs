/**
 * DKT-451: what this PC hands a remote worker for one launch, and nothing else. Sign-ins stay in
 * their usual files here and GitHub tokens in the runner's private home; their values are known
 * secrets from the moment they are read, so that every log, record and reason masks them.
 */
import { mkdir, readdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { homedir as userHome } from 'node:os';
import { join } from 'node:path';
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

export function createCredentials({ home, env = process.env, homedir = userHome() }) {
  const known = new Set();
  const learn = (value) => {
    if (typeof value === 'string' && value.trim().length >= 16) known.add(value.trim());
  };
  const refuse = (reason) => Object.assign(new Error(reason), { startReason: reason });
  let saved; // undefined until read: unknown, not "none"
  let savedAt = -Infinity;
  let reading = null;
  return {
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
