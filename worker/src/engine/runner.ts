// The API engine's runner (task 34): runs one job for one run row, step by step.
//
// A run's steps go through a Steps object, so the same job code runs in two ways:
//   - as a Cloudflare Workflow (workflow.ts): each step's result is stored, a failed step is tried again later, and a
//     run survives the Worker restarting. Used on justfollow.app.
//   - inline (inlineSteps, below): the steps run one after another in the request's waitUntil, with a few quick
//     retries. Used on PR previews (they can't have a Workflow of their own) and in the tests. Fine for short jobs.
//
// Each model call is its own step, logged to the cost log (engine_calls) inside that step, so a step that is tried
// again doesn't log a call twice. A run stops when its calls have cost more than its model row's max_usd, or when the
// stage's spend this month has reached ENGINE_MONTH_USD (default US$100, the Max plan's monthly API credits).

import type { Env, Stage } from '../env.ts';
import { type ModelAnswer, type ModelRequest, EngineError, EngineFailure, callModel, effectiveProvider } from './models.ts';
import { type ModelRow, costOf, failRun, finishRun, getRun, logCall, monthSpend, pickModel, startRun } from './store.ts';
import { askRequest, checkAskInput, cleanAnswers } from './jobs/ask.ts';

/** How a job's steps are run (a Workflow's step, or inline). */
export interface Steps {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

export interface JobContext<I> {
  input: I;
  /** One model call, as its own step. */
  call(step: string, req: ModelRequest): Promise<ModelAnswer>;
}

export interface Job<I, O> {
  /** Checks the run's input (it came from Apps Script; throws a short code if it is wrong). */
  check(raw: unknown): I;
  run(ctx: JobContext<I>): Promise<O>;
}

/** The jobs the engine knows. A job is added here with its model row (migration) and its caller. */
export const JOBS: Record<string, Job<any, any>> = {
  ask: {
    check: checkAskInput,
    async run(ctx) {
      const answer = await ctx.call('answer', askRequest(ctx.input));
      return cleanAnswers(ctx.input, answer.json);
    }
  }
};

export function monthCap(env: Env): number {
  const n = Number(env.ENGINE_MONTH_USD);
  return Number.isFinite(n) && n >= 0 && String(env.ENGINE_MONTH_USD ?? '').trim() !== '' ? n : 100;
}

export function dbFor(env: Env, stage: Stage): D1Database {
  return stage === 'live' ? env.DB : env.DB_TEST;
}

interface Loaded {
  job: string;
  model: ModelRow;
  provider: string;
  input: unknown;
}

/**
 * Runs a run to the end: done with its output, or failed with a reason. Never throws for a job failure (the run row
 * says what happened); throws only if D1 itself can't be reached, so a Workflow tries the whole run again later.
 */
export async function runJob(env: Env, stage: Stage, runId: string, steps: Steps, runner: string, fetchFn?: typeof fetch): Promise<void> {
  const db = dbFor(env, stage);
  let loaded: Loaded | null;
  try {
    loaded = await steps.do('load', async () => {
      const run = await getRun(db, runId);
      if (!run || run.status === 'done' || run.status === 'failed') return null;  // gone, or already finished
      const model = await pickModel(db, run.job);
      if (!model) throw new EngineError('nomodel ' + run.job, true);
      if (!JOBS[run.job]) throw new EngineError('nojob ' + run.job, true);
      const provider = effectiveProvider(env, stage, model);
      await startRun(db, runId, runner, model);
      return { job: run.job, model, provider, input: JSON.parse(run.input || 'null') };
    });
  } catch (err) {
    await steps.do('fail', () => failRun(db, runId, message(err)));
    return;
  }
  if (!loaded) return;
  const { model, provider } = loaded;
  const job = JOBS[loaded.job]!;
  try {
    const input = job.check(loaded.input);
    const output = await job.run({
      input,
      call: (step, req) => steps.do(step, async () => {
        const run = await getRun(db, runId);
        if (run && run.cost_usd > model.max_usd) throw new EngineError('overbudget', true);
        if (provider !== 'mock' && await monthSpend(db) >= monthCap(env)) throw new EngineError('monthcap', true);
        const t0 = Date.now();
        try {
          const answer = await callModel(env, provider, model, req, fetchFn);
          await logCall(db, { run_id: runId, step, ...answer.usage, provider: answer.provider, model: answer.model, status: 'ok',
            cost_usd: provider === 'mock' ? 0 : costOf(model, answer.usage), ms: Date.now() - t0, gateway_log: answer.gatewayLog, error: '' });
          return answer;
        } catch (err) {
          // a call that was made and billed, but whose answer can't be used, still goes in the cost log
          if (err instanceof EngineFailure) {
            await logCall(db, { run_id: runId, step, ...err.answer.usage, provider: err.answer.provider, model: err.answer.model, status: 'error',
              cost_usd: costOf(model, err.answer.usage), ms: Date.now() - t0, gateway_log: err.answer.gatewayLog, error: err.message });
          }
          throw err;
        }
      })
    });
    await steps.do('save', () => finishRun(db, runId, output));
  } catch (err) {
    await steps.do('fail', () => failRun(db, runId, message(err)));
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Steps run one after another in this request, with up to `tries` tries each (not for fatal errors). */
export function inlineSteps(tries = 3, waitMs = 1000): Steps {
  return {
    async do<T>(name: string, fn: () => Promise<T>): Promise<T> {
      for (let i = 1; ; i++) {
        try {
          return await fn();
        } catch (err) {
          if (i >= tries || (err instanceof EngineError && err.fatal)) throw err;
          console.warn('engine step', name, 'try', i, message(err));
          await new Promise((r) => setTimeout(r, waitMs * i));
        }
      }
    }
  };
}
