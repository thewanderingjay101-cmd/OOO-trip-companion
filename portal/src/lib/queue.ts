// The Today queue's filters and counts. Owners and closing come from the Cases table on D1 (task 67): a closed item
// leaves the queue (it is in TodayData.closed), "Mine" is what the signed-in staff member owns, "Unassigned" has no
// owner, and "Urgent" is overdue, due within the hour, or a sign-in problem (the people who can't get in at all).
import type { QueueItem } from '../types.ts';

export type QueueFilter = 'all' | 'mine' | 'unassigned' | 'urgent' | 'closed';

export function isUrgent(i: QueueItem, now: number): boolean {
  return i.due - now < 3600e3 || (i.source === 'Help' && i.kind === 'access');
}

const isCase = (i: QueueItem) => i.source === 'Help' || i.source === 'Flag';

/** items: the open queue; closed: TodayData.closed; me: the signed-in staff email. */
export function filterQueue(items: readonly QueueItem[], f: QueueFilter, now: number, cases = false, me = '', closed: readonly QueueItem[] = []): QueueItem[] {
  const pick = (l: readonly QueueItem[]) => (cases ? l.filter(isCase) : l.slice());
  const base = pick(items);
  switch (f) {
    case 'mine': return base.filter(i => !!me && i.state?.owner === me);
    case 'unassigned': return base.filter(i => !i.state?.owner);
    case 'urgent': return base.filter(i => isUrgent(i, now));
    case 'closed': return pick(closed).sort((a, b) => (b.state?.closedAt ?? 0) - (a.state?.closedAt ?? 0));
    default: return base;
  }
}

export function counts(items: readonly QueueItem[], now: number) {
  return {
    all: items.length,
    overdue: items.filter(i => i.due < now).length,
    urgent: items.filter(i => isUrgent(i, now)).length,
    cases: items.filter(isCase).length
  };
}
