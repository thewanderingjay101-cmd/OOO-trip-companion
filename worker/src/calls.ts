// The calls the Worker answers itself, from D1 (task 60). Every other call goes to Apps Script (api.ts).
// Each handler must match its entry in shared/calls.ts: tsc fails the build if the arguments or answer differ.

import type { WorkerCalls, WorkerCallName } from '../../shared/calls.ts';
import type { Env, Stage } from './env.ts';
import { migrationCount } from './db.ts';
import { opsHandlers } from './ops.ts';
import { logSignal } from './signals.ts';

export interface CallContext {
  env: Env;
  stage: Stage;
  db: D1Database;
}

type Handlers = {
  [K in WorkerCallName]: (ctx: CallContext, ...args: WorkerCalls[K]['args']) => Promise<WorkerCalls[K]['result']>;
};

export const handlers: Handlers = {
  async apiHealth(ctx) {
    // throws (an error answer with a JF- reference) if D1 can't be reached
    const migrations = await migrationCount(ctx.db);
    return { stage: ctx.stage, db: true, migrations };
  },
  logSignal,
  // the Ops portal (task 67): they check every argument themselves, so the page's values are typed unknown there
  ...opsHandlers
};

export function isWorkerCall(fn: string): fn is WorkerCallName {
  return Object.prototype.hasOwnProperty.call(handlers, fn);
}
