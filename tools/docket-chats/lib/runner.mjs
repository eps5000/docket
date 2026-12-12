// DKT-425 RED baseline: the runner contract is exercised by tests before implementation.
export function createRunner() {
  return {
    async runOnce() {},
    async close() {},
    async closeIdle() {},
    activeAgents() { return 0; },
    setAgentCommand() {},
    setHostedRun() {},
    async heartbeatHostedRuns() {},
    state() { return {}; },
  };
}
