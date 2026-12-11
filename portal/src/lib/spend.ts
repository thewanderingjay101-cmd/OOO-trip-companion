// AI spend: the sums and the "Look into these" rule checks, from getSpend's rows (app/appscript/Spend.js).
// Pure functions, tested by tests/spend.test.ts. Every cost is the list-price US$ the daily usage collector records;
// a run it hasn't reached yet counts as not measured, never as zero.
import type { SpendData, SpendRun } from '../types.ts';

export type Range = '7' | '30' | 'month' | '120';

export interface Run extends SpendRun {
  t: number;
}

export function allRuns(d: SpendData): Run[] {
  return d.runs.concat(d.questions)
    .map(r => ({ ...r, t: new Date(r.time.replace(' ', 'T')).getTime() }))
    .filter(r => isFinite(r.t))
    .sort((a, b) => a.t - b.t);
}

/** Start of the range, in ms. "This month" is the calendar month in Singapore. */
export function rangeStart(range: Range, now: number): number {
  if (range === 'month') {
    const sg = new Date(now + 8 * 3600e3);
    return Date.UTC(sg.getUTCFullYear(), sg.getUTCMonth(), 1) - 8 * 3600e3;
  }
  return now - Number(range) * 864e5;
}

export function rangeDays(range: Range, now: number): number {
  return Math.max(1, (now - rangeStart(range, now)) / 864e5);
}

export function median(a: readonly number[]): number | null {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function percentile(a: readonly number[], p: number): number | null {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

const sum = <T,>(a: readonly T[], f: (x: T) => number | null | undefined) => a.reduce((t, x) => t + (f(x) || 0), 0);

/** Share of prompt tokens that came from the cache: cache read ÷ (input + cache write + cache read). */
export function cacheShare(rows: readonly SpendRun[]): number | null {
  const m = rows.filter(r => r.cacheRead != null || r.input != null);
  const all = sum(m, r => (r.input || 0) + (r.cacheWrite || 0) + (r.cacheRead || 0));
  return all ? sum(m, r => r.cacheRead) / all : null;
}

export interface Overview {
  runs: Run[];
  measured: Run[];
  spend: number;
  spendBefore: number | null;
  perApplyMedian: number | null;
  perApplyP90: number | null;
  perRequest: number | null;
  marginPerCreditSgd: number | null;
  cache: number | null;
  flags: number;
  redone: number;
  done: number;
  waiting: number;
}

export function overview(d: SpendData, range: Range, now: number, fx: number): Overview {
  const all = allRuns(d), t0 = rangeStart(range, now), span = now - t0;
  const runs = all.filter(r => r.t >= t0 && r.t <= now);
  const measured = runs.filter(r => r.cost != null);
  const before = all.filter(r => r.t >= t0 - span && r.t < t0 && r.cost != null);
  const applies = measured.filter(r => r.kind === 'apply');
  const withRows = applies.filter(r => r.rows > 0);
  const avgApply = applies.length ? sum(applies, r => r.cost) / applies.length : null;
  const perCredit = d.packs.filter(p => p.currency === 'SGD' && p.credits > 0).map(p => p.price / p.credits);
  const lo = perCredit.length ? Math.min(...perCredit) : null;
  let done = 0, redone = 0;
  for (const t of Object.values(d.quality.trips || {})) { done += t.done; redone += t.redone; }
  return {
    runs, measured,
    spend: sum(measured, r => r.cost),
    spendBefore: before.length ? sum(before, r => r.cost) : null,
    perApplyMedian: median(applies.map(r => r.cost!)),
    perApplyP90: percentile(applies.map(r => r.cost!), 90),
    perRequest: withRows.length ? sum(withRows, r => r.cost) / sum(withRows, r => r.rows) : null,
    marginPerCreditSgd: lo == null || avgApply == null ? null : lo - avgApply * fx,
    cache: cacheShare(measured),
    flags: (d.quality.flags || []).filter(f => new Date(f.time.replace(' ', 'T')).getTime() >= t0).length,
    redone, done,
    waiting: runs.filter(r => r.session && !r.collected).length
  };
}

export interface DayBar { day: string; apply: number; question: number }

/** Spend per day (Singapore days) over the range, oldest first, every day present. */
export function byDay(runs: readonly Run[], range: Range, now: number): DayBar[] {
  const key = (ms: number) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
  const days: DayBar[] = [];
  const idx: Record<string, DayBar> = {};
  for (let t = rangeStart(range, now); key(t) <= key(now); t += 864e5) {
    const k = key(t);
    if (idx[k]) continue;
    const b = { day: k, apply: 0, question: 0 };
    idx[k] = b; days.push(b);
  }
  for (const r of runs) {
    const b = idx[key(r.t)];
    if (b && r.cost != null) b[r.kind] += r.cost;
  }
  return days;
}

export type Level = 'High' | 'Medium' | 'Watch';

export interface Suggestion {
  id: 'cache' | 'single' | 'outliers' | 'redos';
  level: Level;
  title: string;
  detail: string;
  /** Rough US$ a month, or null when the point is quality, not cost. */
  saving: number | null;
  /** Which runs it is about (ids), for "Show runs". */
  runs: string[];
  trip?: string;
}

/** Why a run is worth a look, or '' when it's ordinary. */
export function runTag(r: SpendRun, med: number | null, alert = 1.5): string {
  if (r.cost == null) return 'Not measured';
  if (r.cost > alert) return 'Over US$' + alert.toFixed(2);
  if (med && r.cost >= 4 * med) return `${Math.round(r.cost / med)}× the median`;
  const c = cacheShare([r]);
  if (c != null && c < 0.2 && (r.input || 0) + (r.cacheWrite || 0) + (r.cacheRead || 0) > 20000) return `Cache ${Math.round(c * 100)}%`;
  if (r.kind === 'apply' && r.rows === 1) return 'Single request';
  return '';
}

/**
 * The daily rule checks, ranked by rough monthly saving. The expense-only-on-Opus check needs each request's kind,
 * which the Runs tab doesn't hold yet; it arrives with the runs table on D1 (task 62).
 */
export function suggestions(d: SpendData, range: Range, now: number): Suggestion[] {
  const o = overview(d, range, now, 1);
  const month = 30 / rangeDays(range, now);
  const out: Suggestion[] = [];
  for (const kind of ['question', 'apply'] as const) {
    const rows = o.measured.filter(r => r.kind === kind && (r.cacheRead != null || r.input != null));
    const share = cacheShare(rows);
    if (rows.length >= 3 && share != null && share < 0.6) {
      const cost = sum(rows, r => r.cost);
      out.push({
        id: 'cache', level: share < 0.3 ? 'High' : 'Medium',
        title: `${kind === 'question' ? 'Question' : 'Apply now'} prompts barely cached`,
        detail: `Cache read is ${Math.round(share * 100)}% on ${kind === 'question' ? 'questions' : 'Apply now runs'} (target 60%+). Something early in the prompt changes between runs, so the cache breaks.`,
        saving: cost * (0.6 - share) * 0.8 * month, runs: rows.map(r => r.id).filter(Boolean)
      });
    }
  }
  const applies = o.measured.filter(r => r.kind === 'apply' && r.rows > 0);
  const singles = applies.filter(r => r.rows === 1);
  if (applies.length >= 5 && singles.length / applies.length >= 0.2) {
    out.push({
      id: 'single', level: 'Medium', title: 'Single-request Apply nows',
      detail: `${singles.length} runs applied just 1 request (${Math.round((singles.length / applies.length) * 100)}% of runs). Batching via the waiting bar would roughly halve those runs.`,
      saving: (sum(singles, r => r.cost) / 2) * month, runs: singles.map(r => r.id).filter(Boolean)
    });
  }
  const med = median(o.measured.filter(r => r.kind === 'apply').map(r => r.cost!));
  if (med) {
    const big = o.measured.filter(r => r.kind === 'apply' && r.cost! >= 4 * med);
    if (big.length) out.push({
      id: 'outliers', level: big.length >= 3 ? 'High' : 'Medium', title: 'Runs at 4× the median or more',
      detail: `${big.length} Apply now ${big.length === 1 ? 'run' : 'runs'} cost at least 4× the median (US$${med.toFixed(2)}). Open them to see where the tokens went.`,
      saving: sum(big, r => r.cost! - med) * month, runs: big.map(r => r.id).filter(Boolean)
    });
  }
  for (const [trip, q] of Object.entries(d.quality.trips || {})) {
    if (q.done >= 5 && q.redone / q.done >= 0.2) out.push({
      id: 'redos', level: 'Watch', title: `Redos on ${d.trips[trip] || trip}`,
      detail: `${q.redone} of ${q.done} finished requests were asked again within a day. Likely a quality issue, not cost.`,
      saving: null, runs: [], trip
    });
  }
  const rank = { High: 0, Medium: 1, Watch: 2 } as const;
  return out.sort((a, b) => rank[a.level] - rank[b.level] || (b.saving ?? 0) - (a.saving ?? 0));
}

/** Where a run's tokens went, as shares that add up to 1. */
export function tokenSplit(r: SpendRun): { input: number; cacheWrite: number; cacheRead: number; output: number } | null {
  const total = (r.input || 0) + (r.cacheWrite || 0) + (r.cacheRead || 0) + (r.output || 0);
  if (!total) return null;
  return { input: (r.input || 0) / total, cacheWrite: (r.cacheWrite || 0) / total, cacheRead: (r.cacheRead || 0) / total, output: (r.output || 0) / total };
}

/** A CSV of runs, for Download CSV. */
export function runsCsv(runs: readonly Run[], trips: Record<string, string>): string {
  const head = ['When', 'Kind', 'Id', 'Trip', 'Started by', 'Model', 'Steps', 'Requests', 'Credits', 'Input', 'Cache write', 'Cache read', 'Output', 'Cost (US$)', 'Duration (s)'];
  const q = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"' : s;
  };
  return [head, ...runs.map(r => [r.time, r.kind === 'apply' ? 'Apply now' : 'Question', r.id, trips[r.trip] || r.trip, r.email || r.name, r.model, r.steps, r.rows, r.credits, r.input, r.cacheWrite, r.cacheRead, r.output, r.cost, r.secs])]
    .map(row => row.map(q).join(',')).join('\n');
}
