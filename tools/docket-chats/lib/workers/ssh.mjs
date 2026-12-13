// RED baseline: SSH placement is not available yet.
export function createSshAdapter() {
  return {
    async check() {
      throw new Error('SSH machine check is unavailable');
    },
    async prepare() {
      throw new Error('SSH worktree is unavailable');
    },
    async openBridge() {
      throw new Error('SSH worker bridge is unavailable');
    },
    async start() {
      throw new Error('SSH ACP agent is unavailable');
    },
    async teardown() {},
  };
}
