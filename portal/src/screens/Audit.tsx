import { useState } from 'react';
import type { AuditEntry } from '../types.ts';
import { href, Loading, Problem, Search, useCall } from '../App.tsx';
import { maskEmail, shortWhen, whenOf } from '../lib/format.ts';
import { ACTION_LABEL } from '../lib/actions.ts';

/** The Audit trail (task 67): every staff action, newest first. Lines are never edited or deleted. */
export function AuditScreen() {
  const { data: d, error } = useCall<{ now: number; entries: AuditEntry[] }>('opsAudit', [{}]);
  const [who, setWho] = useState('');
  const head = (
    <div className="top">
      <div className="title"><h1>Audit trail</h1><p className="sub">every staff action in the portal, newest first · the last 200</p></div>
      <Search />
    </div>
  );
  if (error) return <>{head}<Problem error={error} /></>;
  if (!d) return <>{head}<Loading /></>;
  const staff = [...new Set(d.entries.map(a => a.staffName))];
  const list = who ? d.entries.filter(a => a.staffName === who) : d.entries;
  return (
    <>
      {head}
      <section className="card">
        <div className="card-head">
          <h2>{list.length} {list.length === 1 ? 'action' : 'actions'}</h2>
          {staff.length > 1 && <div className="seg" role="group" aria-label="Staff">
            <button type="button" aria-pressed={!who} onClick={() => setWho('')}>Everyone</button>
            {staff.map(s => <button key={s} type="button" aria-pressed={who === s} onClick={() => setWho(s)}>{s}</button>)}
          </div>}
        </div>
        <div className="scroll"><table>
          <thead><tr><th>When</th><th>Staff</th><th>Action</th><th>Case</th><th>Person</th><th>Detail</th></tr></thead>
          <tbody>{list.map(a => (
            <tr key={a.id}>
              <td className="nowrap" title={whenOf(a.at)}>{shortWhen(a.at, d.now)}</td>
              <td>{a.staffName}</td>
              <td>{ACTION_LABEL[a.action] || a.action}{a.result !== 'ok' && <> <span className="pill bad">{a.result}</span></>}</td>
              <td>{a.caseRef ? <a href={href('case', a.caseRef)}>{a.caseRef}</a> : '—'}</td>
              <td>{a.person ? <a href={href('person', a.person)}>{maskEmail(a.person)}</a> : '—'}</td>
              <td className="muted">{a.action === 'reply' ? `“${a.detail.length > 90 ? a.detail.slice(0, 88) + '…' : a.detail}”` : a.detail}{a.reason ? ` · ${a.reason}` : ''}</td>
            </tr>
          ))}</tbody>
        </table>{!list.length && <p className="empty">No staff actions yet.</p>}</div>
      </section>
    </>
  );
}
