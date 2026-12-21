/** Typed owner requests for the Notices page and Overview. */
import type { RouteQueryInput } from '@docket/shared';
import { api, queryKeys } from './api.js';

export const noticesClient = {
  list: (query: RouteQueryInput<'notices.list'> = {}) => api['notices.list']({ query }),
  read: (id: string) => api['notices.read']({ params: { id } }),
  acknowledge: (id: string, expected_version: number) =>
    api['notices.acknowledge']({ params: { id }, body: { expected_version } }),
  undo: (id: string, expected_version: number) =>
    api['notices.undo']({ params: { id }, body: { expected_version } }),
  useful: (id: string, expected_version: number, useful: boolean) =>
    api['notices.useful']({ params: { id }, body: { expected_version, useful } }),
  keys: queryKeys.notices,
};
