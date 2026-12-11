// The Today queue's filters and counts. No case status exists yet (it comes with the Cases table on D1), so
// "Unassigned" is everything and "Mine" is empty until then; "Urgent" is overdue, due within the hour, or a
// sign-in problem (the people who can't get in at all).
import type { QueueItem } from '../types.ts';

export type QueueFilter = 'all' | 'mine' | 'unassigned' | 'urgent';

export function isUrgent(i: QueueItem, now: number): boolean {
  return i.due - now < 3600e3 || (i.source === 'Help' && i.kind === 'access');
}

export function filterQueue(items: readonly QueueItem[], f: QueueFilter, now: number, cases = false): QueueItem[] {
  const base = cases ? items.filter(i => i.source === 'Help' || i.source === 'Flag') : items.slice();
  switch (f) {
    case 'mine': return [];
    case 'urgent': return base.filter(i => isUrgent(i, now));
    default: return base;
  }
}

export function counts(items: readonly QueueItem[], now: number) {
  return {
    all: items.length,
    overdue: items.filter(i => i.due < now).length,
    urgent: items.filter(i => isUrgent(i, now)).length,
    cases: items.filter(i => i.source === 'Help' || i.source === 'Flag').length
  };
}
