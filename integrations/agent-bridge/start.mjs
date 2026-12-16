import { readFileSync } from 'node:fs';
import { resolveDataDirectory } from '../../server/data-directory.mjs';
import { makeBridge, sharedCards } from './server.mjs';

const [configPath] = process.argv.slice(2);
const { port, origin, tokenFile, dbPath, allowlistFile } = JSON.parse(readFileSync(configPath, 'utf8'));
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid port');
const tokens = JSON.parse(readFileSync(tokenFile, 'utf8'));
const server = makeBridge({
  tokens, origin,
  dataDirectory: Array.isArray(tokens) ? undefined : resolveDataDirectory(),
  listCards: () => sharedCards(dbPath, allowlistFile)
});
server.listen(port, '127.0.0.1', () => console.log('Canban agent bridge listening on loopback'));
