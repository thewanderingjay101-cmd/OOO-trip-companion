import { useState } from 'react';
import type { ApiError } from '../api.ts';
import type { QueueItem, StaffMe, TodayData } from '../types.ts';
import { href, Loading, Problem, Search } from '../App.tsx';
import { counts, filterQueue, type QueueFilter } from '../lib/queue.ts';
import { clockOf, dueLabel, greeting, headerDate, maskEmail } from '../lib/format.ts';

const SOURCE_TONE: Record<QueueItem['source'], string> = { Help: 'blue', Flag: 'warn', 'Cost alert': '', Lockout: 'bad' };

function Row({ i, d }: { i: QueueItem; d: TodayData }) {
  const due = dueLabel(i.due, d.now);
  const open = i.source === 'Help' || i.source === 'Flag' ? href('case', i.ref) : i.source === 'Cost alert' ? href('spend', 'run', i.ref) : '';
  const trip = d.trips[i.trip]?.name || i.trip || '—';
  const sub = i.source === 'Help' ? `${i.ref} · Help, ${i.kind || 'general'}${i.status ? ' · ' + i.status : ''}`
    : i.source === 'Flag' ? `${i.ref} · Not right? flag${i.run ? ' on run ' + i.run : ''}`
    : i.source === 'Lockout' ? `Until ${clockOf(i.until || i.due)} · ${i.trip ? 'organiser emailed' : 'plain app link'}`
    : i.note || i.ref;
  return (
    <tr className={open ? 'click' : ''} onClick={open ? () => { location.hash = open.slice(1); } : undefined}>
      <td><span className={'pill ' + due.tone}>{due.text}</span></td>
      <td className="what">{open ? <a href={open} onClick={e => e.stopPropagation()}><b>{i.source === 'Help' || i.source === 'Flag' ? `“${i.what}”` : i.what}</b></a> : <b>{i.what}</b>}<small>{sub}</small></td>
      <td>{trip}</td>
      <td>{i.email ? <a href={href('person', i.email)} onClick={e => e.stopPropagation()}>{i.who || maskEmail(i.email)}</a> : i.who || '—'}</td>
      <td><span className={'pill ' + SOURCE_TONE[i.source]}>{i.source}</span></td>
      <td><span className="pill bad">Unassigned</span></td>
    </tr>
  );
}

export function Today({ me, state, cases = false }: { me: StaffMe; state: { data: TodayData | null; error: ApiError | null }; cases?: boolean }) {
  const [f, setF] = useState<QueueFilter>('all');
  const d = state.data;
  const head = (
    <div className="top">
      <div className="title">
        <h1>{cases ? 'Cases' : `${greeting(d?.now ?? Date.now())}, ${(me.name || me.email).split(/[\s@]/)[0]}`}</h1>
        <p className="sub">{headerDate(d?.now ?? Date.now())} · {cases ? 'help requests and "Not right?" flags' : 'everything that needs a person, across every trip'}</p>
      </div>
      <Search />
    </div>
  );
  if (state.error) return <>{head}<Problem error={state.error} /></>;
  if (!d) return <>{head}<Loading /></>;
  const c = counts(d.items, d.now);
  const list = filterQueue(d.items, f, d.now, cases);
  const base = cases ? d.items.filter(i => i.source === 'Help' || i.source === 'Flag') : d.items;
  const seg = (id: QueueFilter, label: string, n: number) => <button type="button" aria-pressed={f === id} onClick={() => setF(id)}>{label} {n}</button>;
  return (
    <>
      {head}
      {!cases && (
        <div className="tiles">
          <div className="tile"><div className="k">Open items</div><div className={'v' + (c.overdue ? ' bad' : '')}>{c.all}</div><div className="n">{c.overdue} overdue · last {d.days} days</div></div>
          <div className="tile"><div className="k">Trips on the road</div><div className="v">{d.onRoad.length}</div><div className="n">{d.onRoad.map(t => t.name).join(', ') || 'None today'}</div></div>
          <div className="tile"><div className="k">Concierge steps this week</div><div className="v muted">–</div><div className="n">Comes with the Concierge desk</div></div>
          <div className="tile"><div className="k">Runs failed, 24h</div><div className={'v' + (d.tiles.failed24 ? ' bad' : '')}>{d.tiles.failed24}</div><div className="n">Apply now and questions</div></div>
          <div className="tile"><div className="k">Emails today</div><div className="v">{d.tiles.emailsToday} / {d.tiles.emailCap}</div><div className="n">{d.tiles.emailReserve} kept for sign-in codes</div></div>
        </div>
      )}
      <div className="banner">Read-only for now: owners, closing and replies come with the Cases table, so this shows every item from the last {d.days} days.</div>
      <div className={cases ? '' : 'grid2'}>
        <section className="card">
          <div className="card-head">
            <h2>{cases ? 'Open cases' : 'Today queue'}</h2>
            <div className="seg" role="group" aria-label="Filter">
              {seg('all', 'All', base.length)}{seg('mine', 'Mine', 0)}{seg('unassigned', 'Unassigned', base.length)}{seg('urgent', 'Urgent', filterQueue(d.items, 'urgent', d.now, cases).length)}
            </div>
          </div>
          <div className="scroll">
            <table>
              <thead><tr><th>Due</th><th>What</th><th>Trip</th><th>Who</th><th>Source</th><th>Owner</th></tr></thead>
              <tbody>{list.map(i => <Row key={i.source + i.ref} i={i} d={d} />)}</tbody>
            </table>
            {!list.length && <p className="empty">{f === 'mine' ? 'Nothing is assigned to anyone yet: owners come with the Cases table.' : 'Nothing here. 🎉'}</p>}
          </div>
        </section>
        {!cases && (
          <div>
            <section className="card">
              <h2 style={{ marginBottom: 14 }}>On the road now</h2>
              {d.onRoad.length ? d.onRoad.map(t => (
                <div className="road" key={t.key}>
                  <div className="row"><b>{t.name}</b>{t.open ? <span className="pill warn">{t.open} open</span> : <span className="pill good">All good</span>}</div>
                  <div>Day {t.day} of {t.days}{t.place ? ' · ' + t.place : ''}</div>
                  <div className="muted" style={{ fontSize: 13 }}>{t.people} people{d.env === 'test' ? ' · beta data' : ''}</div>
                </div>
              )) : <p className="empty">No trip is happening today.</p>}
            </section>
            <section className="card cream">
              <h2>Assistant's read of today</h2>
              <p className="sub" style={{ color: 'var(--ink-2)' }}>
                {c.urgent ? `${c.urgent} of ${c.all} items are urgent (sign-in trouble or due within the hour). Start with the top of the queue.` : c.all ? 'Nothing urgent. Work down the queue by due time.' : 'The queue is clear.'}
              </p>
              <p className="note">From the queue's rules. The assistant's own read comes in phase 2.</p>
            </section>
          </div>
        )}
      </div>
    </>
  );
}
