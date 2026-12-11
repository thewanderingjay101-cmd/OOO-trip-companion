// The Ops portal's case and Audit shapes (task 67, 11 Dec 2026), shared by the Worker (worker/src/ops.ts) and the
// portal (portal/). The tables are in worker/migrations/0002_ops.sql. Times are milliseconds since 1970.

export type CaseStatus = 'open' | 'closed';

/** Why a case was closed. The first is the default on the Close menu. */
export const CLOSE_REASONS = ['Fixed', 'Answered', 'Duplicate', 'Not needed'] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** The fixes the Case and Person screens offer (app/appscript/Staff.js opsFix). */
export const FIXES = ['clearLimit', 'sendCode', 'resendInvite', 'askOrganiser', 'signOutAll'] as const;
export type FixName = (typeof FIXES)[number];

/** What the portal sends with an action: the queue item or case it is about. */
export interface OpsItem {
  /** The case key: the reference, or for a lockout LOCK_…@<until> (a lock that comes back is a new case). */
  key: string;
  source: string;
  kind?: string;
  trip?: string;
  email?: string;
}

/** What staff have added to a queue item: owner and status. */
export interface CaseState {
  key: string;
  owner: string;
  ownerName: string;
  status: CaseStatus;
  closedAt: number | null;
  closedReason: string;
  lastReplyAt: number | null;
  updatedAt: number;
}

export type AuditAction = 'assign' | 'close' | 'reopen' | 'reply' | FixName;

/** One Audit line. */
export interface AuditEntry {
  id: number;
  at: number;
  staff: string;
  staffName: string;
  action: AuditAction | string;
  caseRef: string;
  trip: string;
  person: string;
  /** Short text for the line: who it went to, what changed. */
  detail: string;
  reason: string;
  /** 'ok', or 'failed: <code>'. */
  result: string;
}

/** The key a queue item's case is stored under. */
export function caseKey(i: { ref: string; source: string; due?: number; until?: number }): string {
  return i.source === 'Lockout' ? `${i.ref}@${i.until ?? i.due ?? 0}` : i.ref;
}
