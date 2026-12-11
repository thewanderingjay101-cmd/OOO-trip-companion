import { useMemo, useState } from 'react';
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

const FIXES: Record<FixId, (d: CaseData, meant: string) => { title: string; sub: string; to?: string }> = {
  clearLimit: () => ({ title: 'Clear code limit', sub: 'Lets them request a new code now' }),
  resendInvite: (_d, meant) => ({ title: 'Resend the invite', sub: 'To ' + maskEmail(meant) }),
  linkEmail: () => ({ title: 'Add other email', sub: 'Links this address to their invite (needs organiser OK)' }),
  openPerson: d => ({ title: 'Open their person record', sub: 'All trips, phones, credits', to: href('person', d.case.email) })
};

export function CaseScreen({ refId, me }: { refId: string; me: StaffMe }) {
  const { data: d, error } = useCall<CaseData>('opsCase', [refId]);
  const s = useMemo(() => (d ? summarise(d) : null), [d]);
  const [reply, setReply] = useState<string | null>(null);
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
  const off = 'Comes with the Cases and Audit tables';
  return (
    <>
      {top(`“${c.message.length > 44 ? c.message.slice(0, 42).trimEnd() + '…' : c.message}”`,
        <><a href={href('today')}>Today</a> › Cases › {c.ref} · opened {clockOf(c.time)}{c.source === 'Help' ? (c.kind === 'access' ? ' from the sign-in screen' : ' from Get help') : ' from Not right?'}</>,
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span className={'pill ' + due.tone}>{due.text}</span>
          <button className="btn" disabled title={off}>Assign to me</button>
          <button className="btn" disabled title={off}>Close</button>
        </div>)}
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
              <button className="btn dark" disabled title={off}>Send and close</button>
              <button className="btn" disabled title={off}>Send, keep open</button>
              <button className="btn" disabled title="Comes with the assistant in phase 2">Redraft with the assistant</button>
            </div>
            <p className="note">Sending comes with the Cases and Audit tables. Until then, copy this into Gmail and reply as hello@.</p>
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
              return f.to
                ? <a key={id} className="fix" href={f.to}><span><b>{f.title}</b><small>{f.sub}</small></span>›</a>
                : <button key={id} className="fix" aria-disabled="true" title={off} onClick={e => e.preventDefault()}><span><b>{f.title}</b><small>{f.sub}</small></span>›</button>;
            })}
            <p className="note">Every action here will be written to the Audit trail with your name and the case reference. Until that table exists, the fixes stay off.</p>
          </section>
          <section className="card">
            <h2 style={{ marginBottom: 12 }}>Case history</h2>
            <ol className="hist">
              <li>{clockOf(c.time)} · Opened from {c.source === 'Help' ? (c.kind === 'access' ? '“Trouble signing in?”' : 'Get help') : '“Not right?”'}</li>
              {c.sentTo && <li>{clockOf(c.time)} · Emailed {c.sentTo === 'organiser' ? 'the organiser and team' : 'the team'}</li>}
              <li>Linked {d.records.length - 1} records automatically</li>
              {due.tone === 'bad' && <li>Passed its target, now {due.text}</li>}
            </ol>
          </section>
        </div>
      </div>
    </>
  );
}
