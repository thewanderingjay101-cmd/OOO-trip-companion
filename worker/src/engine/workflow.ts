// The engine's Cloudflare Workflow (task 34): one instance per run, started by route.ts. Each step of the run is a
// Workflow step: its result is stored, a failed step is tried again (twice, 10 s then 20 s later), and the run carries
// on after a Worker restart. A failure the engine marks fatal (a bad request, a refusal, over budget) isn't retried.
//
// Only worker/src/main.ts (the Worker's entry) imports this file: it needs the cloudflare: modules, which the Node tests
// can't load, so the tests run the same runJob with inline steps instead.

import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { NonRetryableError } from 'cloudflare:workflows';
import type { EngineParams, Env } from '../env.ts';
import { EngineError } from './models.ts';
import { runJob, type Steps } from './runner.ts';

export class EngineFlow extends WorkflowEntrypoint<Env, EngineParams> {
  async run(event: Readonly<WorkflowEvent<EngineParams>>, step: WorkflowStep): Promise<void> {
    const { runId, stage } = event.payload;
    const steps: Steps = {
      do: <T>(name: string, fn: () => Promise<T>) => step.do(name, {
        retries: { limit: 2, delay: '10 seconds', backoff: 'exponential' },
        timeout: '3 minutes'
      }, async () => {
        try {
          // a step's result is stored as JSON; undefined isn't, so a step with nothing to return stores null
          const out = await fn();
          return (out === undefined ? null : out) as never;
        } catch (err) {
          if (err instanceof EngineError && err.fatal) throw new NonRetryableError(err.message);
          throw err;
        }
      }) as Promise<T>
    };
    await runJob(this.env, stage === 'live' ? 'live' : 'test', runId, steps, 'workflow');
  }
}
