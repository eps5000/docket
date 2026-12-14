import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startAgent } from './acp-client.mjs';
export { nodeRequirementReason } from './node-requirement.mjs';

const presetsPath = fileURLToPath(new URL('../agents.json', import.meta.url));

export function signInStep(config, platform = process.platform) {
  let step = config?.sign_in;
  if (!step && config?.command === 'npx' && Array.isArray(config.sign_in_args)) {
    const args = [...(config.args || []), ...config.sign_in_args];
    if (
      args.every((arg) => typeof arg === 'string' && /^[A-Za-z0-9@/._-]+$/.test(arg)) &&
      args.some((arg) =>
        /^@agentclientprotocol\/(?:claude-agent-acp|codex-acp)@\d+\.\d+\.\d+$/.test(arg),
      )
    ) {
      step = `${platform === 'win32' ? 'Open PowerShell from the Start menu and run:' : 'In a terminal, run:'} ${platform === 'win32' ? 'npx.cmd' : 'npx'} ${args.join(' ')}`;
    }
  }
  return typeof step === 'string' && step.length <= 160 && /^[^\x00-\x1f\x7f]+$/.test(step)
    ? step.trim()
    : null;
}

export async function readPresets() {
  return JSON.parse(await readFile(presetsPath, 'utf8'));
}

function mergeJson(base, override) {
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] =
      value && typeof value === 'object' && !Array.isArray(value)
        ? mergeJson(
            result[key] && typeof result[key] === 'object' && !Array.isArray(result[key])
              ? result[key]
              : {},
            value,
          )
        : value;
  }
  return result;
}

/** Existing runner configs keep their commands; exact shipped presets inherit adapter facts. */
export function withPresetSignIn(agents, presets) {
  return agents.map((agent) => {
    const preset = presets.find(
      (candidate) =>
        candidate.name === agent.name &&
        candidate.command === agent.command &&
        JSON.stringify(candidate.args || []) === JSON.stringify(agent.args || []),
    );
    if (!preset) return agent;
    let withCost =
      preset.cost_resets_on_process_start === true
        ? { ...agent, cost_resets_on_process_start: true }
        : agent;
    if (preset.bridge_server_name)
      withCost = { ...withCost, bridge_server_name: preset.bridge_server_name };
    if (preset.config_env_json) {
      const env = { ...withCost.env };
      for (const [key, override] of Object.entries(preset.config_env_json)) {
        let original = {};
        try {
          if (env[key] ?? process.env[key]) original = JSON.parse(env[key] ?? process.env[key]);
        } catch {
          throw new Error(`${key} is not valid JSON`);
        }
        if (!original || typeof original !== 'object' || Array.isArray(original))
          throw new Error(`${key} must be a JSON object`);
        env[key] = JSON.stringify(mergeJson(original, override));
      }
      withCost = { ...withCost, env };
    }
    if (!signInStep(preset)) return withCost;
    const legacy = ['Run claude auth login in PowerShell.', 'Run codex login in PowerShell.'];
    if (withCost.sign_in && !legacy.includes(withCost.sign_in)) return withCost;
    const { sign_in: _old, ...rest } = withCost;
    return { ...rest, sign_in_args: preset.sign_in_args };
  });
}

export async function checkAgents(agents, cwd, options = {}) {
  return Promise.all(
    agents.map(async (config) => {
      let agent;
      try {
        agent = await startAgent(config, cwd, () => {});
        let signedIn = null;
        try {
          const status = await agent.authStatus(options.authTimeoutMs);
          signedIn = ['authenticated', 'not_required'].includes(status.state)
            ? true
            : status.state === 'unauthenticated'
              ? false
              : null;
        } catch (error) {
          // Only an explicitly unsupported auth/status method with no offered
          // auth methods implies no sign-in. Timeouts and other failures are unknown.
          if (error?.code === -32601 && agent.authMethods.length === 0) signedIn = true;
        }
        return {
          name: config.name,
          ...(signInStep(config) ? { sign_in: signInStep(config) } : {}),
          ...(config.project_key ? { project_key: config.project_key } : {}),
          state: signedIn === true ? 'ready' : signedIn === false ? 'signed_out' : 'auth_unknown',
          starts: true,
          signed_in: signedIn,
          version: agent.agentInfo.version || null,
          last_seen_at: new Date().toISOString(),
        };
      } catch (error) {
        return {
          name: config.name,
          ...(signInStep(config) ? { sign_in: signInStep(config) } : {}),
          ...(config.project_key ? { project_key: config.project_key } : {}),
          state: 'unavailable',
          starts: false,
          signed_in: false,
          version: null,
          reason: error.startReason || 'Agent could not start',
          last_seen_at: new Date().toISOString(),
        };
      } finally {
        await agent?.close();
      }
    }),
  );
}
