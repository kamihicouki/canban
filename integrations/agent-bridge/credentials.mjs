export const agentIdPattern = '^[a-z][a-z0-9_-]{0,31}$';
const agentId = new RegExp(agentIdPattern);

export function tokenEntries(tokens) {
  const entries = Array.isArray(tokens)
    ? tokens.map(token => ({ agent: null, token }))
    : Object.entries(tokens ?? {}).map(([agent, token]) => ({ agent, token }));
  if (!entries.length || entries.length > 8 ||
      entries.some(({ agent, token }) => (agent !== null && !agentId.test(agent)) ||
        typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) ||
      new Set(entries.map(({ token }) => token)).size !== entries.length) {
    throw new Error('invalid bridge token configuration');
  }
  return entries;
}
