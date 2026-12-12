export function validateConfig(config) {
  const required = ['agents', 'repository', 'chatsFolder', 'bridgePath', 'home'];
  if (!config || !Array.isArray(config.agents) || required.some((key) => !config[key])) {
    throw new Error('Runner config needs agents, repository, chatsFolder, bridgePath and home');
  }
  function scan(value) {
    if (
      typeof value === 'string' &&
      /(?:--|\b)(?:api[-_]?key|token|secret|password|credential)\s*(?:=|:)/i.test(value)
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
  return config;
}
