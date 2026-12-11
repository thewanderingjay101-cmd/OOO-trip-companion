import { useEffect, useState } from 'react';
import type { AuditEntry, PersonData, StaffMe } from '../types.ts';
import type { FixName, OpsItem } from '../../../shared/ops.ts';
import { ACTION_LABEL, actionError, auditLines, fix as runFix } from '../lib/actions.ts';
import { href, Loading, Problem, Search, useCall } from '../App.tsx';
import { dayOf, initials, maskEmail, shortWhen, whenOf } from '../lib/format.ts';

export function PersonScreen({ email }: { email: string; me: StaffMe }) {
  const { data: d, error, reload } = useCall<PersonData>('opsPerson', [email]);
  const [show, setShow] = useState(false);
  const [ask, setAsk] = useState<{ name: FixName; target: string; trip: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [lines, setLines] = useState<AuditEntry[]>([]);
  const loadLines = () => { auditLines({ person: email }).then(r => setLines(r.entries)).catch(() => setLines([])); };
  useEffect(loadLines, [email]);
  const off = 'Comes in a later phase';
  const askFix = (name: FixName, text: string, trip = '', target = email) => { setMsg(null); setAsk({ name, target, trip, text }); };
  const doFix = async () => {
    if (!ask) return;
    setBusy(true);
    const item: OpsItem = { key: 'person', source: 'Person', trip: ask.trip, email };
    try { const r = await runFix(item, ask.name, ask.target); setMsg({ text: r.note }); reload(); } catch (e) { setMsg({ text: actionError(e), bad: true }); }
    finally { setBusy(false); setAsk(null); loadLines(); }
  };
  const top = (title: string, sub: React.ReactNode) => (
    <div className="top">
      <div className="title"><h1>{title}</h1><p className="sub crumbs">{sub}</p></div>
      <button className="btn" onClick={() => askFix('signOutAll', `Sign ${maskEmail(email)} out on every phone? They sign back in with a new code.`)}>Sign out everywhere</button>
      <button className="btn dark" disabled title="Goodwill credits stay with the project assistant on request (JY, 9 Dec)">Gift or refund credits</button>
      <Search />
    </div>
  );
  const crumbs = (shown: string) => <><a href={href('today')}>Today</a> › People · {shown} {!show && <button className="btn small" onClick={() => setShow(true)} title="Shows the full address on this screen">Show</button>}</>;
  if (error) return <>{top(maskEmail(email), crumbs(maskEmail(email)))}<Problem error={error} /></>;
  if (!d) return <>{top(maskEmail(email), crumbs(maskEmail(email)))}<Loading /></>;
  const name = d.person?.name || d.trips.find(t => t.nameOnTrip)?.nameOnTrip || maskEmail(d.email);
  const hour = d.emails.filter(e => e.kind === 'code' && e.time > d.now - 3600e3);
  const bounced = hour.filter(e => /fail|bounce/i.test(e.status)).length;
  const openHelp = d.help.filter(h => h.time > d.now - 7 * 864e5);
  const notJoined = d.trips.filter(t => t.status && t.status !== 'Active');
  const lastSession = d.sessions.slice().sort((a, b) => b.created - a.created)[0];
  const events = [
    ...d.emails.map(e => ({ time: e.time, text: `${e.kind === 'code' ? 'Code' : e.kind[0]?.toUpperCase() + e.kind.slice(1)} email · ${e.status}`, bad: /fail|bounce|refused/i.test(e.status) })),
    ...d.errors.map(e => ({ time: e.time, text: `${e.ref} · ${e.fn} · ${e.message}`, bad: true }))
  ].sort((a, b) => b.time - a.time).slice(0, 20);
  return (
    <>
      {top(name, crumbs(show ? d.email : maskEmail(d.email)))}
      {ask && (
        <div className="card closebox" role="dialog" aria-label="Confirm">
          <b>{ask.text}</b><small className="muted">Written to the Audit trail with your name.</small>
          <button className="btn dark" disabled={busy} onClick={doFix}>{busy ? 'Working…' : 'Yes, do it'}</button>
          <button className="btn" onClick={() => setAsk(null)}>Cancel</button>
        </div>
      )}
      {msg && <div className={'banner' + (msg.bad ? ' bad' : ' good')} role="status">{msg.text}</div>}
      <section className="card" style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="avatar big">{initials(name, d.email)}</span>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2>{name} {d.duckType && <span className="pill warn" style={{ verticalAlign: 'middle' }}>{d.duckType}</span>}</h2>
          <div className="muted">{d.person?.created ? 'Joined Just Follow ' + dayOf(d.person.created) + ' · ' : ''}{d.trips.length} {d.trips.length === 1 ? 'trip' : 'trips'}{d.person?.lastSeen ? ' · last seen ' + whenOf(d.person.lastSeen) : ''}</div>
        </div>
        {openHelp.length > 0 && <span className="pill bad">{openHelp.length} help {openHelp.length === 1 ? 'request' : 'requests'} this week</span>}
        {notJoined.map(t => <span key={t.trip} className="pill warn">{t.status} on {t.name}</span>)}
      </section>
      <div className="tiles">
        <div className="tile"><div className="k">Credits</div><div className="v">{d.credits.unlimited ? '∞' : d.credits.balance}</div><div className="n">{d.credits.rows.length} credit log rows</div></div>
        <div className="tile"><div className="k">Apply now runs</div><div className="v">{d.runs}</div><div className="n">{d.questions} questions</div></div>
        <div className="tile"><div className="k">Phones signed in</div><div className="v">{d.sessions.length}</div><div className="n">{lastSession ? (lastSession.device || 'device') + ' · since ' + dayOf(lastSession.created) : 'none'}</div></div>
        <div className="tile"><div className="k">Codes asked, 1h</div><div className={'v' + (hour.length >= 5 ? ' bad' : '')}>{hour.length}</div><div className="n">{bounced} failed</div></div>
      </div>
      <div className="grid2">
        <div>
          <section className="card">
            <h2 style={{ marginBottom: 10 }}>Trips</h2>
            <div className="scroll"><table>
              <thead><tr><th>Trip</th><th>Role</th><th>Status</th><th>Name on trip</th><th>Actions</th></tr></thead>
              <tbody>{d.trips.map(t => (
                <tr key={t.trip}>
                  <td><b>{t.name}</b><small>{t.start && t.end ? `${t.start} to ${t.end}` : t.trip}</small></td>
                  <td>{t.role || '—'}</td>
                  <td><span className={'pill ' + (t.status === 'Active' || !t.status ? 'good' : 'warn')}>{t.status || 'Active'}{t.added && t.status !== 'Active' ? ' ' + dayOf(t.added) : ''}</span></td>
                  <td>{t.nameOnTrip || '—'}</td>
                  <td>{t.status && t.status !== 'Active' ? <button className="btn small" onClick={() => askFix('resendInvite', `Send the ${t.name} invite to ${maskEmail(d.email)} again?`, t.trip)}>Resend invite</button> : null}</td>
                </tr>
              ))}</tbody>
            </table>{!d.trips.length && <p className="empty">Not on any trip.</p>}</div>
          </section>
          <section className="card">
            <div className="card-head"><h2>Credit log</h2><span className="hint">all changes, newest first</span></div>
            <div className="scroll"><table>
              <thead><tr><th>When</th><th>Change</th><th>Source</th><th>By</th><th>Note</th></tr></thead>
              <tbody>{d.credits.rows.map((r, i) => (
                <tr key={i}><td>{dayOf(r.time)}</td><td>{r.change > 0 ? '+' + r.change : r.change}</td><td>{r.source}</td><td>{r.by || '—'}</td><td>{r.note || r.ref || '—'}</td></tr>
              ))}</tbody>
            </table>{!d.credits.rows.length && <p className="empty">No credit changes.</p>}</div>
            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button className="btn" disabled title="Goodwill credits stay with the project assistant on request (JY, 9 Dec)">+ Goodwill credits</button>
              <button className="btn" disabled title={off}>Refund a run</button>
            </div>
          </section>
          <section className="card">
            <div className="card-head"><h2>Sign-in and safety</h2><span className="hint">emails and errors, last 30 days</span></div>
            <div className="scroll"><table>
              <thead><tr><th>Time</th><th>Event</th></tr></thead>
              <tbody>{events.map((e, i) => <tr key={i}><td className="nowrap" title={whenOf(e.time)}>{shortWhen(e.time, d.now)}</td><td>{e.bad ? <span style={{ color: 'var(--persimmon)' }}>{e.text}</span> : e.text}</td></tr>)}</tbody>
            </table>{!events.length && <p className="empty">Nothing in the last 30 days.</p>}</div>
            <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
              <button className="btn dark" onClick={() => askFix('clearLimit', `Clear the code limit for ${maskEmail(d.email)}?`)}>Clear code limit</button>
              <button className="btn" onClick={() => askFix('sendCode', `Send ${maskEmail(d.email)} a sign-in code now?`)}>Send a sign-in code</button>
            </div>
            <p className="note">Each fix is written to the <a href={href('audit')}>Audit trail</a>. A different address goes through the organiser, from the case.</p>
          </section>
        </div>
        <div>
          <section className="card">
            <h2 style={{ marginBottom: 10 }}>Help requests</h2>
            {d.help.length ? <ul style={{ paddingLeft: 18, margin: 0 }}>{d.help.slice(0, 8).map(h => <li key={h.ref}><a href={href('case', h.ref)}>{h.ref}</a> · {dayOf(h.time)} · {h.message}</li>)}</ul> : <p className="empty">None.</p>}
          </section>
          <section className="card">
            <h2 style={{ marginBottom: 10 }}>Staff actions</h2>
            {lines.length ? <ul style={{ paddingLeft: 18, margin: 0 }}>{lines.slice(0, 10).map(a => <li key={a.id}>{shortWhen(a.at, d.now)} · {ACTION_LABEL[a.action] || a.action}{a.caseRef ? <> on <a href={href('case', a.caseRef)}>{a.caseRef}</a></> : ''} · {a.staffName}{a.result !== 'ok' ? ' · ' + a.result : ''}</li>)}</ul> : <p className="empty">None yet.</p>}
          </section>
          <section className="card">
            <h2 style={{ marginBottom: 10 }}>Staff notes</h2>
            <textarea placeholder="Visible to staff only" disabled title="Comes in a later phase" />
          </section>
        </div>
      </div>
    </>
  );
}
