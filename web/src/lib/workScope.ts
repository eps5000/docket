import { PROJECT_KEY_RE } from '../../../shared/src/mcp/limits.js';
import { readString, STORAGE_KEYS } from './persistence';

/** The shell's persisted project scope, also read before the app starts Work. */
export function readWorkScope(): string {
  const value = readString(STORAGE_KEYS.scope);
  return value && PROJECT_KEY_RE.test(value) ? value : 'all';
}
