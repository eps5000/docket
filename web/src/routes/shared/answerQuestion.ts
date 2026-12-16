/**
 * The one way the owner's pages answer through today's route (DKT-656): the
 * answer names the version of the question the page read, so Docket refuses it
 * when the question changed since. `expected_version` must be given; null only
 * when the page read none (a failed read), which Docket refuses while several
 * questions are on. ESLint keeps every other caller off the route.
 */
import type { RouteBodyInput } from '@docket/shared';
import { apiClient } from '../../app/queryClient';

type Body = RouteBodyInput<'items.answer'>;

export function answerQuestion(
  itemId: string,
  {
    expected_version,
    ...body
  }: Omit<Body, 'expected_version'> & { expected_version: number | null },
) {
  return apiClient['items.answer']({
    params: { id: itemId },
    body: { ...(expected_version === null ? {} : { expected_version }), ...body } as Body,
  });
}
