/**
 * DKT-637: the old release contract reserved this exact check prefix for
 * verification on production. Keep historical rows and their true state, but
 * the owner decision no longer lets them hold development work open.
 */
export function obsoleteProductionSmoke(text: string): boolean {
  return /^Production smoke\b/i.test(text);
}
