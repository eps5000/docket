import { notImplemented, type ServiceDeps, type UpdaterService } from './contracts.js';
export function createUpdaterService(_deps: ServiceDeps): UpdaterService {
  return {
    status: notImplemented('updater.status'),
    next: notImplemented('updater.next'),
    request: notImplemented('updater.request'),
    cancel: notImplemented('updater.cancel'),
    acknowledge: notImplemented('updater.acknowledge'),
    report: notImplemented('updater.report'),
  };
}
