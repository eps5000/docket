/**
 * DKT-637: the old release contract reserved these exact check titles for
 * verification on production. Keep historical rows and their true state, but
 * the owner decision no longer lets them hold development work open.
 */
export function obsoleteProductionSmoke(text: string): boolean {
  return ['Production smoke', 'Production smoke on the deployed release'].includes(text.trim());
}
