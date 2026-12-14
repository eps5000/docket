import type { OnboardingChange } from '@docket/shared';
import type { WorkFilter } from '../../../../shared/src/work-filter.js';
import type { WorkLayout } from '../../lib/paths';

// The page and the pre-app entry use these together; the contract test compares
// them with the API's accepted enum values.
const WORK_LAYOUTS = ['board', 'list', 'map', 'timeline'] as const;
const ONBOARDING_CHANGES = ['created', 'enriched'] as const;

/** The URL state read by Work and by its tiny pre-app entry. */
export function readWorkParams(params: URLSearchParams) {
  const layout = params.get('layout');
  return {
    layout: ((WORK_LAYOUTS as readonly string[]).includes(layout ?? '')
      ? layout
      : 'board') as WorkLayout,
    epic: params.get('epic') || undefined,
    label: params.get('label') || undefined,
    onboarding: params.get('onboarding') || undefined,
    onboarding_change: (ONBOARDING_CHANGES as readonly string[]).includes(
      params.get('onboarding_change') ?? '',
    )
      ? (params.get('onboarding_change') as OnboardingChange)
      : undefined,
  };
}

/** One query builder for the page and the request launched before app startup. */
export function workQuery(
  scope: string,
  params: ReturnType<typeof readWorkParams>,
  filter: WorkFilter,
) {
  const epicHas = filter.has.filter((key) => key !== 'archived');
  return {
    level: 'epics' as const,
    scope,
    layout: params.layout,
    epic: params.epic,
    label: params.label,
    onboarding: params.onboarding,
    onboarding_change: params.onboarding_change,
    filter_target: 'epics' as const,
    quick: filter.quick,
    ...(epicHas.length ? { has: epicHas.join(',') } : {}),
    ...(filter.types?.length ? { type: filter.types.join(',') } : {}),
  };
}

/** The same URL serialization as the typed API client, kept small for the pre-app entry. */
export function workUrl(query: ReturnType<typeof workQuery>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) search.set(key, String(value));
  }
  return `/api/work?${search.toString()}`;
}
