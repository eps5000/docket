// DKT-444 RED placeholder: worker dispatch is not implemented yet.
export function createDispatchLoop() {
  return { async dispatchOnce() { return false; }, async heartbeat() {}, async close() {} };
}
