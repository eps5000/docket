import { z } from 'zod';
import { workersRoutes, workerMachineSchema } from '../api/workers.js';
import {
  mutationInput,
  mutationOutput,
  projectKey,
  readInput,
  readOutput,
  runIdField,
} from './common.js';

const update = workersRoutes['workers.updateMachine'];
export const saveInput = mutationInput({
  run_id: runIdField,
  machine: workersRoutes['workers.createMachine'].body.omit({ idempotency_key: true }),
  id: update.params.shape.id.optional(),
  expected_version: update.body.shape.expected_version.optional(),
});
export const saveOutput = mutationOutput({ machine: workerMachineSchema });
export const listInput = readInput({ project: projectKey.optional() });
export const listOutput = readOutput({ machines: z.array(workerMachineSchema) });
