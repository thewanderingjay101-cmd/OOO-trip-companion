import { useMemo, useState } from 'react';
import { CLOSE_REASONS, type CloseReason, type FixName, type OpsItem } from '../../../shared/ops.ts';
import { ACTION_LABEL, actionError, assign, closeCase, fix as runFix, reopen, reply as sendReply } from '../lib/actions.ts';
import type { CaseData, StaffMe } from '../types.ts';
import { href, Loading, Problem, Search, useCall } from '../App.tsx';
import { clockOf, dueLabel, maskEmail, shortWhen, whenOf } from '../lib/format.ts';
import { draftReply, summarise, type FixId } from '../lib/summary.ts';

const WHERE_TONE: Record<string, string> = { 'Email log': '', 'Error log': 'bad', Members: '', Support: 'blue', Feedback: 'warn' };

/** What the app sends with a help request (app/template.html helpDetails), read loosely. */
export function parseDetails(s: string): { phone: string; version: string; lastRef: string; signedIn: string } {
  let o: Record<string, unknown> = {};
  try { const j: unknown = JSON.parse(s); if (j && typeof j === 'object') o = j as Record<string, unknown>; } catch { /* plain text */ }
  const ua = String(o.phone || '');
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : '';
  const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : /Firefox/.test(ua) ? 'Firefox' : '';
  return { phone: [device, browser].filter(Boolean).join(' · ') || (ua ? ua.slice(0, 40) : ''), version: String(o.version || '').slice(0, 30), lastRef: String(o.lastRef || ''), signedIn: String(o.signedIn || '') };
}

type ActResult = { note?: string; to?: string; provider?: string; state?: unknown };
type FixRow = { title: string; sub: string; to?: string; run?: { name: FixName; target: string; confirm: string } };
const FIXES: Record<FixId, (d: CaseData, meant: string) => FixRow> = {
  clearLimit: d => ({ title: 'Clear code limit', sub: 'Lets them request a new code now',
    run: { name: 'clearLimit', target: d.case.email, confirm: `Clear the code limit for ${maskEmail(d.case.email)}?` } }),
  resendInvite: (d, meant) => ({ title: 'Resend the invite', sub: 'To ' + maskEmail(meant),
    run: { name: 'resendInvite', target: meant, confirm: `Send the ${d.trip?.name || 'trip'} invite to ${maskEmail(meant)} again?` } }),
  askOrganiser: d => ({ title: 'Ask the organiser to add this email', sub: 'Emails the organiser; they add it in Manage people',
    run: { name: 'askOrganiser', target: d.case.email, confirm: `Email the organiser of ${d.trip?.name || 'the trip'} to add ${maskEmail(d.case.email)}?` } }),
  openPerson: d => ({ title: 'Open their person record', sub: 'All trips, phones, credits', to: href('person', d.case.email) })
};

/** One line of the case history, from an Audit line. */
function historyLine(a: CaseData['history'][number], staff: Record<string, string>): string {
  const to = a.detail.split(' → ')[1] || '';
  const what = a.action === 'assign' ? (to === 'nobody' ? 'Unassigned' : 'Assigned to ' + (staff[to] || to))
    : a.action === 'close' ? `Closed: ${a.detail}${a.reason ? ' (' + a.reason + ')' : ''}`
    : a.action === 'reply' ? 'Replied from hello@'
    : (ACTION_LABEL[a.action] || a.action) + (a.detail ? ` · ${a.detail}` : '');
  return `${clockOf(a.at)} · ${what} · ${a.staffName}${a.result === 'ok' ? '' : ' · ' + a.result}`;
}

export function CaseScreen({ refId, me }: { refId: string; me: StaffMe }) {
  const { data: d, error, reload } = useCall<CaseData>('opsCase', [refId]);
  const s = useMemo(() => (d ? summarise(d) : null), [d]);
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState<CloseReason>('Fixed');
  const [note, setNote] = useState('');
  const [ask, setAsk] = useState<FixId | null>(null);
  const run = async (what: string, f: () => Promise<ActResult>, done: (r: ActResult) => string) => {
    setBusy(what); setMsg(null);
    try { const r = await f(); setMsg({ text: done(r) }); reload(); } catch (e) { setMsg({ text: actionError(e), bad: true }); reload(); } finally { setBusy(''); setAsk(null); }
  };
  const top = (title: string, sub: React.ReactNode, side?: React.ReactNode) => (
    <div className="top">
      <div className="title"><h1>{title}</h1><p className="sub crumbs">{sub}</p></div>
      {side}
      <Search />
    </div>
  );
  if (error) return <>{top(refId, <><a href={href('today')}>Today</a> › Cases › {refId}</>)}<Problem error={error} what="case" /></>;
  if (!d || !s) return <>{top(refId, <><a href={href('today')}>Today</a> › Cases › {refId}</>)}<Loading /></>;
  const c = d.case;
  const due = dueLabel(c.time + (c.kind === 'access' ? 3600e3 : c.source === 'Flag' ? 4 * 3600e3 : 864e5), d.now);
  const det = parseDetails(c.details);
  const text = reply ?? draftReply(d, s, me.name);
  const item: OpsItem = { key: c.ref, source: c.source, kind: c.kind, trip: c.trip, email: c.email };
  const st = d.state;
  const mine = st?.owner === me.email;
  const closed = st?.status === 'closed';
  const sentNote = (r: ActResult) => r.provider === 'outbox' ? `Logged to ${maskEmail(r.to || '')} (test backend: kept in the outbox, not emailed)` : `Sent to ${maskEmail(r.to || '')}`;
  return (
    <>
      {top(`“${c.message.length > 44 ? c.message.slice(0, 42).trimEnd() + '…' : c.message}”`,
        <><a href={href('today')}>Today</a> › Cases › {c.ref} · opened {clockOf(c.time)}{c.source === 'Help' ? (c.kind === 'access' ? ' from the sign-in screen' : ' from Get help') : ' from Not right?'}</>,
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {closed ? <span className="pill good">Closed · {st?.closedReason}</span> : <span className={'pill ' + due.tone}>{due.text}</span>}
          {!closed && (mine
            ? <button className="btn" disabled={!!busy} onClick={() => run('assign', () => assign(item, ''), () => 'Unassigned')}>Unassign me</button>
            : <button className="btn" disabled={!!busy} onClick={() => run('assign', () => assign(item, me.email), () => 'Assigned to you')}>{st?.owner ? `Take from ${st.ownerName}` : 'Assign to me'}</button>)}
          {closed
            ? <button className="btn" disabled={!!busy} onClick={() => run('reopen', () => reopen(item), () => 'Reopened')}>Reopen</button>
            : <button className="btn" aria-expanded={closing} onClick={() => setClosing(x => !x)}>Close</button>}
        </div>)}
      {closing && !closed && (
        <div className="card closebox">
          <b>Close {c.ref} as</b>
          <div className="seg" role="radiogroup" aria-label="Reason">{CLOSE_REASONS.map(r => <button key={r} type="button" role="radio" aria-checked={reason === r} aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div>
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={300} placeholder="Note for the Audit trail (optional)" aria-label="Note" />
          <button className="btn dark" disabled={!!busy} onClick={() => run('close', () => closeCase(item, reason, note), () => 'Closed as ' + reason).then(() => setClosing(false))}>Close case</button>
          <button className="btn" onClick={() => setClosing(false)}>Cancel</button>
        </div>
      )}
      {msg && <div className={'banner' + (msg.bad ? ' bad' : ' good')} role="status">{msg.text}</div>}
      <div className="grid2">
        <div>
          <section className="card">
            <div className="card-head"><h2>What they sent</h2><span className="pill blue">{c.source}{c.kind ? ' · ' + c.kind : ''}</span></div>
            <p className="quote">“{c.message}”</p>
            <div className="chips">
              <div className="chip"><div className="k">Name</div>{c.name || '—'}</div>
              <div className="chip"><div className="k">Typed email</div>{c.email ? <a href={href('person', c.email)}>{maskEmail(c.email)}</a> : '—'}</div>
              <div className="chip"><div className="k">Trip</div>{d.trip?.name || c.trip || '—'}</div>
              {det.phone && <div className="chip"><div className="k">Phone</div>{det.phone}</div>}
              {det.version && <div className="chip"><div className="k">App version</div>{det.version}</div>}
              {det.lastRef && <div className="chip"><div className="k">Last error</div>{det.lastRef}</div>}
            </div>
          </section>
          <section className="card">
            <div className="card-head"><h2>Matching records</h2><span className="hint">same email or trip, from a day before to 2 hours after</span></div>
            <div className="scroll"><table>
              <thead><tr><th>Time</th><th>Where</th><th>What</th></tr></thead>
              <tbody>{d.records.map((r, i) => (
                <tr key={i}>
                  <td className="nowrap" title={whenOf(r.time)}>{r.time ? shortWhen(r.time, d.now) : '—'}</td>
                  <td><span className={'pill ' + (WHERE_TONE[r.where] ?? '')}>{r.where}</span></td>
                  <td>{r.what}{r.status && <> · <span className={/fail|bounce|refused/i.test(r.status) ? 'pill bad' : 'muted'}>{r.status}</span></>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </section>
          <section className="card">
            <div className="card-head"><h2>Reply</h2><span className="hint">sends from hello@justfollow.app · logged on the case</span></div>
            <label className="muted" htmlFor="reply" style={{ display: 'block', marginBottom: 8, fontWeight: 600 }}>Message to {c.name || maskEmail(c.email)}</label>
            <textarea id="reply" value={text} onChange={e => setReply(e.target.value)} />
            <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
              <button className="btn dark" disabled={!!busy || !text.trim()} onClick={() => run('reply', () => sendReply(item, text, true), r => sentNote(r) + ' and closed as Answered')}>{busy === 'reply' ? 'Sending…' : 'Send and close'}</button>
              <button className="btn" disabled={!!busy || !text.trim()} onClick={() => run('reply', () => sendReply(item, text, false), sentNote)}>Send, keep open</button>
              <button className="btn" disabled title="Comes with the assistant in phase 2">Redraft with the assistant</button>
            </div>
            {st?.lastReplyAt ? <p className="note">Last reply sent {shortWhen(st.lastReplyAt, d.now)}. Their answer arrives in the hello@ inbox.</p> : <p className="note">Their answer arrives in the hello@ inbox.</p>}
          </section>
        </div>
        <div>
          <section className="card cream">
            <h2>Assistant's summary</h2>
            <p style={{ marginBottom: 8 }}>{s.text}</p>
            {s.fix && <p style={{ margin: 0 }}><b>Suggested fix:</b> {s.fix}</p>}
            <p className="note">From the sign-in rules, no AI call. The assistant's own read comes in phase 2.</p>
          </section>
          <section className="card">
            <h2 style={{ marginBottom: 14 }}>Fix it from here</h2>
            {s.fixes.map(id => {
              const f = FIXES[id](d, s.meant);
              if (f.to) return <a key={id} className="fix" href={f.to}><span><b>{f.title}</b><small>{f.sub}</small></span>›</a>;
              const r = f.run!;
              return ask === id
                ? <div key={id} className="fix confirm"><span><b>{r.confirm}</b><small>Written to the Audit trail with your name.</small></span>
                    <span style={{ display: 'flex', gap: 8 }}><button className="btn dark small" disabled={!!busy} onClick={() => run(id, () => runFix(item, r.name, r.target), x => x.note || 'Done')}>{busy === id ? 'Working…' : 'Yes, do it'}</button><button className="btn small" onClick={() => setAsk(null)}>Cancel</button></span></div>
                : <button key={id} className="fix" onClick={() => setAsk(id)}><span><b>{f.title}</b><small>{f.sub}</small></span>›</button>;
            })}
            <p className="note">Every action here is written to the <a href={href('audit')}>Audit trail</a> with your name and the case reference.</p>
          </section>
          <section className="card">
            <h2 style={{ marginBottom: 12 }}>Case history</h2>
            <ol className="hist">
              <li>{clockOf(c.time)} · Opened from {c.source === 'Help' ? (c.kind === 'access' ? '“Trouble signing in?”' : 'Get help') : '“Not right?”'}</li>
              {c.sentTo && <li>{clockOf(c.time)} · Emailed {c.sentTo === 'organiser' ? 'the organiser and team' : 'the team'}</li>}
              <li>Linked {d.records.length - 1} records automatically</li>
              {d.history.map(a => <li key={a.id} className={a.result === 'ok' ? '' : 'bad'}>{historyLine(a, d.staff)}</li>)}
              {due.tone === 'bad' && !closed && <li>Passed its target, now {due.text}</li>}
            </ol>
          </section>
        </div>
      </div>
    </>
  );
}
