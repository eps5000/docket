import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startAgent } from './acp-client.mjs';
export { nodeRequirementReason } from './node-requirement.mjs';

const presetsPath = fileURLToPath(new URL('../agents.json', import.meta.url));

export function signInStep(config) {
  const step = config?.sign_in;
  return typeof step === 'string' && step.length <= 160 && /^[^\x00-\x1f\x7f]+$/.test(step)
    ? step.trim()
    : null;
}

export async function readPresets() {
  return JSON.parse(await readFile(presetsPath, 'utf8'));
}

/** Existing runner configs keep their commands; only exact shipped presets inherit new display copy. */
export function withPresetSignIn(agents, presets) {
  return agents.map((agent) => {
    if (agent.sign_in) return agent;
    const preset = presets.find(
      (candidate) =>
        candidate.name === agent.name &&
        candidate.command === agent.command &&
        JSON.stringify(candidate.args || []) === JSON.stringify(agent.args || []),
    );
    return preset && signInStep(preset) ? { ...agent, sign_in: signInStep(preset) } : agent;
  });
}

export async function checkAgents(agents, cwd) {
  return Promise.all(
    agents.map(async (config) => {
      let agent;
      try {
        agent = await startAgent(config, cwd, () => {});
        let signedIn = null;
        try {
          const status = await agent.authStatus();
          signedIn = ['authenticated', 'not_required'].includes(status.state)
            ? true
            : status.state === 'unauthenticated'
              ? false
              : null;
        } catch {
          // Older ACP agents do not implement auth/status. Empty auth methods mean
          // no sign-in is offered; otherwise keep the result explicitly unknown.
          if (agent.authMethods.length === 0) signedIn = true;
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
