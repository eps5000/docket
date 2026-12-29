import { ToolError } from '@docket/shared';
import type { ToolHandlers } from '../register.js';

export const workersHandlers: Pick<ToolHandlers, 'save_worker_machine' | 'list_worker_machines'> = {
  save_worker_machine: ({ id, expected_version, machine }, ctx) =>
    ctx.mutate((w) => {
      const service = ctx.services.workerMachines;
      if (id === undefined && expected_version === undefined)
        return service.createMachine(w, machine);
      if (id === undefined || expected_version === undefined)
        throw new ToolError(
          'validation',
          'Pass id and expected_version together to update a worker machine.',
        );
      return service.updateMachine(w, id, machine, expected_version);
    }),
  list_worker_machines: ({ project }, ctx) =>
    ctx.services.workerMachines.machines(ctx.read, project),
};
