export function validateConfig(config) {
  const credentialFlag =
    /^--(?:[a-z0-9]+[-_])*(?:api[-_]?key|access[-_]?key|private[-_]?key|token|secret|password|credential)(?:$|[=:]|[-_](?:file|path|value)(?:$|[=:]))/i;
  const required = ['agents', 'repository', 'chatsFolder', 'bridgePath', 'home'];
  if (!config || !Array.isArray(config.agents) || required.some((key) => !config[key])) {
    throw new Error('Runner config needs agents, repository, chatsFolder, bridgePath and home');
  }
  function scan(value) {
    if (
      typeof value === 'string' &&
      (credentialFlag.test(value) ||
        /(?:--|\b)(?:api[-_]?key|token|secret|password|credential)\s*(?:=|:)/i.test(value))
    ) {
      throw new Error('Runner config must not contain credentials');
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, nested] of Object.entries(value)) {
      if (/(?:api[_-]?key|token|secret|password|credential|hostCapability)/i.test(key)) {
        throw new Error('Runner config must not contain credentials');
      }
      scan(nested);
    }
  }
  scan(config);
  if (config.workerMode !== undefined && typeof config.workerMode !== 'boolean')
    throw new Error('workerMode must be true or false');
  if (config.workerMode) {
    if (
      typeof config.workersFolder !== 'string' ||
      !config.workersFolder ||
      typeof config.workerBranchOwner !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(config.workerBranchOwner)
    )
      throw new Error('Worker mode needs workersFolder and workerBranchOwner');
  }
  return config;
}
