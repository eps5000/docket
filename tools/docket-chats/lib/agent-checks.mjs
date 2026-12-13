import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startAgent } from './acp-client.mjs';

const presetsPath = fileURLToPath(new URL('../agents.json', import.meta.url));

export async function readPresets() {
  return JSON.parse(await readFile(presetsPath, 'utf8'));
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
          signedIn = ['authenticated', 'not_required'].includes(status.state);
        } catch {
          // Older ACP agents do not implement auth/status. Empty auth methods mean
          // no sign-in is offered; otherwise keep the result explicitly unknown.
          if (agent.authMethods.length === 0) signedIn = true;
        }
        return {
          name: config.name,
          ...(config.project_key ? { project_key: config.project_key } : {}),
          state: signedIn === true ? 'ready' : signedIn === false ? 'signed_out' : 'auth_unknown',
          starts: true,
          signed_in: signedIn,
          version: agent.agentInfo.version || null,
          last_seen_at: new Date().toISOString(),
        };
      } catch {
        return {
          name: config.name,
          ...(config.project_key ? { project_key: config.project_key } : {}),
          state: 'unavailable',
          starts: false,
          signed_in: false,
          version: null,
          last_seen_at: new Date().toISOString(),
        };
      } finally {
        await agent?.close();
      }
    }),
  );
}
