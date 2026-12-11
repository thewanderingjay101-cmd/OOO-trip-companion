// Formatting for the Ops portal: times in Singapore (the team's time zone), money, masked emails.

export const TEAM_TZ = 'Asia/Singapore';

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: TEAM_TZ, ...o });
const dayKey = (ms: number) => fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

/** "7:41 PM" */
export function clockOf(ms: number): string {
  return fmt({ hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
}

/** "9 Dec" */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${fmt({ day: 'numeric' }).format(d)} ${fmt({ month: 'short' }).format(d)}`;
}

/** "9 Dec 6:40 PM" */
export function whenOf(ms: number): string {
  return `${dayOf(ms)} ${clockOf(ms)}`;
}

/** Today's clock, an earlier day's date, for tables. */
export function shortWhen(ms: number, now: number): string {
  return dayKey(ms) === dayKey(now) ? clockOf(ms) : dayOf(ms);
}

/** "Thursday 10 December · 9:36 PM Singapore" */
export function headerDate(now: number): string {
  const d = new Date(now);
  return `${fmt({ weekday: 'long' }).format(d)} ${fmt({ day: 'numeric' }).format(d)} ${fmt({ month: 'long' }).format(d)} · ${clockOf(now)} Singapore`;
}

/** "Good morning" / "Good afternoon" / "Good evening" in Singapore. */
export function greeting(now: number): string {
  const h = Number(fmt({ hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export type DueTone = 'bad' | 'warn' | 'plain';

/** The Due pill on the queue: "1h overdue", "in 40 min", "Today 10 PM", "Wed 9 AM". */
export function dueLabel(due: number, now: number): { text: string; tone: DueTone } {
  const mins = Math.round((due - now) / 60e3);
  if (mins < 0) {
    const late = -mins;
    return { text: late < 60 ? `${late} min overdue` : late < 48 * 60 ? `${Math.floor(late / 60)}h overdue` : `${Math.floor(late / 1440)}d overdue`, tone: 'bad' };
  }
  if (mins < 60) return { text: `in ${Math.max(1, mins)} min`, tone: 'warn' };
  const hour = fmt({ hour: 'numeric' }).format(new Date(due)).replace(':00', '');
  if (dayKey(due) === dayKey(now)) return { text: `Today ${hour}`, tone: 'warn' };
  return { text: `${fmt({ weekday: 'short' }).format(new Date(due))} ${hour}`, tone: 'plain' };
}

/** "mei.tan@example.com" to "mei.t…@example.com": enough to tell people apart, not enough to copy. */
export function maskEmail(e: string): string {
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  const local = e.slice(0, at), domain = e.slice(at + 1);
  const keep = local.length <= 3 ? 1 : Math.min(5, Math.ceil(local.length / 2));
  return `${local.slice(0, keep)}…@${domain}`;
}

export type Currency = 'USD' | 'SGD';

/** A US$ amount in the chosen currency. */
export function money(usd: number | null | undefined, cur: Currency, fx: number, dp = 2): string {
  if (usd == null || !isFinite(usd)) return '–';
  const v = cur === 'SGD' ? usd * fx : usd;
  return `${v < 0 ? '−' : ''}${cur === 'SGD' ? 'S$' : 'US$'}${Math.abs(v).toFixed(dp)}`;
}

export function pct(a: number, b: number): string {
  return b ? `${Math.round((a / b) * 100)}%` : '–';
}

export function initials(name: string, email = ''): string {
  const src = name.trim() || email.split('@')[0] || '?';
  if (/^[A-Za-z]{2,3}$/.test(src)) return src.toUpperCase();
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}
