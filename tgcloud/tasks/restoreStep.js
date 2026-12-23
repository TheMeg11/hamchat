// One step of a restore; lib/restore.js decides which one and enqueues the next.
import { restoreStep } from '../lib/restore.js';
import { withTaskObservability } from '../lib/taskObservability.js';

export default async function (input, _ctx) {
  return await withTaskObservability('restoreStep', () => restoreStep(input?.runId));
}
