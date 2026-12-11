// Staff actions (task 67): owners, closing, replies and fixes, through the Worker (worker/src/ops.ts), which checks
// the staff role, does the action and writes the Audit line. Plain functions, so the screens stay simple.
import { call, ApiError } from '../api.ts';
import type { AuditEntry, CaseState, CloseReason, FixName, OpsItem } from '../../../shared/ops.ts';

export const assign = (item: OpsItem, owner: string) => call<{ state: CaseState }>('opsAssign', item, owner);
export const closeCase = (item: OpsItem, reason: CloseReason, note: string) => call<{ state: CaseState }>('opsClose', item, reason, note);
export const reopen = (item: OpsItem) => call<{ state: CaseState }>('opsReopen', item);
export const reply = (item: OpsItem, text: string, close: boolean) => call<{ to: string; provider: string; state: CaseState }>('opsReply', item, text, close);
export const fix = (item: OpsItem, name: FixName, target = '') => call<{ note: string; state: CaseState | null }>('opsFix', item, name, target);
export const auditLines = (filter: { ref?: string; person?: string }) => call<{ now: number; entries: AuditEntry[] }>('opsAudit', filter);

/** Plain words for an action's error code. */
export function actionError(e: unknown): string {
  const code = e instanceof ApiError ? e.code : 'network';
  const ref = e instanceof ApiError && e.ref ? ` (Ref ${e.ref})` : '';
  const m: Record<string, string> = {
    toomany: 'Already done too often for this person in the last hour. Try again later.',
    mailcap: 'Today\'s email limit is reached, so nothing was sent.',
    nomember: 'That address isn\'t on the trip (or the trip has no organiser).',
    taken: 'That address is already on the trip.',
    badtrip: 'This case has no trip, so there is no invite to send.',
    notrips: 'That address is on no trip, so no code was sent.',
    codelimit: 'They have reached the code limit. Clear it first.',
    nothing: 'This case isn\'t in the records any more.',
    empty: 'Write a message first.',
    toolong: 'The message is too long (2,000 characters at most).',
    notstaff: 'Only staff can do this.',
    signin: 'Your sign-in has ended. Sign in again in the app.',
    network: 'Couldn\'t reach the server. Try again.'
  };
  return (m[code] || `Didn't work: "${code}"`) + ref;
}

export const ACTION_LABEL: Record<string, string> = {
  assign: 'Owner changed', close: 'Closed', reopen: 'Reopened', reply: 'Replied', clearLimit: 'Cleared the code limit', sendCode: 'Sent a sign-in code',
  resendInvite: 'Resent the invite', askOrganiser: 'Asked the organiser', signOutAll: 'Signed out everywhere'
};
