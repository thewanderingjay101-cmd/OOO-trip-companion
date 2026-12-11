// Typed server calls (task 71): the same {fn, args} -> {ok, result} wire as the old page's callServer, checked against
// the Worker's call list in shared/calls.ts. If the Worker changes a call, this page stops building. Screens use it as
// they move to React (tasks 72 and 73); the old screens keep their own callServer until then.
import type { ApiAnswer, WorkerCallName, WorkerCalls } from '../../shared/calls.ts';

declare global {
  interface Window { __api?: string }
}

/** A failed call: `code` is the server's short error code ("signin", "badcall", ...), `ref` the JF- reference if any. */
export class CallError extends Error {
  code: string;
  ref: string | undefined;
  constructor(code: string, ref?: string) {
    super(code);
    this.code = code;
    this.ref = ref;
  }
}

// A page newer than its backend (deploy order, 7 Dec 2026): the backend answers "badcall" for a call it doesn't know
// yet, so wait and ask again, every 15 seconds for up to 3 minutes, as the old page's callServer does.
export const BADCALL_WAIT_MS = 15000, BADCALL_TRIES = 12;
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Calls a Worker call by name. `result` comes back as a JSON string on the wire; this parses it to its type.
 *  For the justfollow.app pages only (fetch to window.__api); the Apps Script page keeps the old screens. */
export async function call<N extends WorkerCallName>(fn: N, ...args: WorkerCalls[N]['args']): Promise<WorkerCalls[N]['result']> {
  const url = window.__api;
  if (!url) throw new CallError('noserver');
  for (let tries = 0; ; tries++) {
    // text/plain keeps it a simple request (no CORS preflight), as the old page does
    const res = await fetch(url, {
      method: 'POST', redirect: 'follow', credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn, args })
    });
    if (!res.ok) throw new CallError('http ' + res.status);
    const j = await res.json() as ApiAnswer;
    if (j.ok) return JSON.parse(j.result) as WorkerCalls[N]['result'];
    if (j.error === 'badcall' && tries < BADCALL_TRIES) { await wait(BADCALL_WAIT_MS); continue; }
    throw new CallError(j.error || 'error', j.ref);
  }
}
