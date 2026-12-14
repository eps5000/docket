import type { APIResponse, Route } from '@playwright/test';

/** Keep a conditional 304 (and errors) intact before a fixture edits JSON. */
export async function passNonSuccess(route: Route, response: APIResponse): Promise<boolean> {
  if (response.ok()) return false;
  await route.fulfill({ response });
  return true;
}
