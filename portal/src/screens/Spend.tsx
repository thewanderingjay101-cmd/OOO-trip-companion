import { useMemo, useState } from 'react';
import type { SpendData } from '../types.ts';
import { STAGE } from '../api.ts';
import { href, Loading, Problem, Search, useCall } from '../App.tsx';
import { dayOf, maskEmail, money, pct, whenOf, type Currency } from '../lib/format.ts';
import { byDay, median, overview, runTag, runsCsv, suggestions, tokenSplit, type Range, type Run } from '../lib/spend.ts';

function pref<T extends string>(k: string, ok: readonly T[], d: T): T {
  try { const v = localStorage.getItem(k) as T | null; return v && ok.includes(v) ? v : d; } catch { return d; }
}
function save(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

const RANGES: [Range, string][] = [['7', '7 days'], ['30', '30 days'], ['month', 'This month'], ['120', '120 days']];

function RunRecord({ r, d, med, m }: { r: Run; d: SpendData; med: number | null; m: (n: number | null, dp?: number) => string }) {
  const split = tokenSplit(r);
  const tag = runTag(r, med);
  return (
    <section className="card">
      <div className="card-head"><h2>{r.kind === 'apply' ? 'Run' : 'Question'} {r.id || ''} · {d.trips[r.trip] || r.trip}</h2>{tag && <span className="pill warn">{tag}</span>}</div>
      <div className="chips" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="chip"><div className="k">Cost</div>{m(r.cost)}{r.cost != null && med ? ` · ${(r.cost / med).toFixed(1)}× the median` : ''}</div>
        <div className="chip"><div className="k">Model</div>{r.model || '—'}</div>
        <div className="chip"><div className="k">Steps</div>{r.steps ?? '—'}</div>
        <div className="chip"><div className="k">Duration</div>{r.secs != null ? `${Math.floor(r.secs / 60)} min ${Math.round(r.secs % 60)} s` : '—'}</div>
        <div className="chip"><div className="k">Requests</div>{r.rows || '—'}</div>
        <div className="chip"><div className="k">Credits</div>{r.credits} charged</div>
      </div>
      {split && <>
        <div className="muted" style={{ marginTop: 14, fontSize: 14, fontWeight: 600 }}>Where the tokens went</div>
        <div className="split">
          <i style={{ flex: split.input, background: '#3F51B5' }} /><i style={{ flex: split.cacheWrite, background: '#8C9AE0' }} />
          <i style={{ flex: split.cacheRead, background: '#C5CCF0' }} /><i style={{ flex: split.output, background: '#E0A21B' }} />
        </div>
        <div className="legend" style={{ flexWrap: 'wrap' }}>
          <span><i style={{ background: '#3F51B5' }} />Input {pct(split.input, 1)}</span><span><i style={{ background: '#8C9AE0' }} />Cache write {pct(split.cacheWrite, 1)}</span>
          <span><i style={{ background: '#C5CCF0' }} />Cache read {pct(split.cacheRead, 1)}</span><span><i style={{ background: '#E0A21B' }} />Output {pct(split.output, 1)}</span>
        </div>
      </>}
      {r.note && <p className="note">Note: {r.note}</p>}
      <div style={{ display: 'grid', gap: 8, marginTop: 16 }}>
        {r.email && <a className="btn" href={href('person', r.email)}>Open {d.people[r.email] ? d.people[r.email] + "'s" : 'the person\'s'} record</a>}
        {r.session && <a className="btn" href={r.session} target="_blank" rel="noopener">Open the run's session ↗</a>}
        <button className="btn" disabled title="The Trip screen comes in phase 2">Open trip timeline</button>
      </div>
    </section>
  );
}

export function SpendScreen({ runId }: { runId: string }) {
  const { data: d, error } = useCall<SpendData>('getSpend', []);
  const [range, setRange] = useState<Range>(() => pref('jf-ops-range', ['7', '30', 'month', '120'] as const, '30'));
  const [cur, setCur] = useState<Currency>(() => pref('jf-admin-cur', ['USD', 'SGD'] as const, 'USD'));
  const [fx] = useState(() => { try { return Number(localStorage.getItem('jf-admin-fx')) || 1.35; } catch { return 1.35; } });
  const [only, setOnly] = useState<string[] | null>(null);
  const [look, setLook] = useState(false);
  const [more, setMore] = useState(false);
  const now = d ? new Date(d.now).getTime() : Date.now();
  const o = useMemo(() => (d ? overview(d, range, now, fx) : null), [d, range, now, fx]);
  const sugg = useMemo(() => (d ? suggestions(d, range, now) : []), [d, range, now]);
  const m = (n: number | null, dp = 2) => money(n, cur, fx, dp);
  const head = (
    <>
      <div className="top">
        <div className="title"><h1>AI spend</h1><p className="sub">Monitoring and troubleshooting · every Apply now and question · list-price cost from the daily usage collector, whichever model runs it</p></div>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 22, alignItems: 'center' }}>
        <div className="seg" role="group" aria-label="Range">{RANGES.map(([k, l]) => <button key={k} type="button" aria-pressed={range === k} onClick={() => { setRange(k); save('jf-ops-range', k); }}>{l}</button>)}</div>
        <div className="seg" role="group" aria-label="Currency">{(['USD', 'SGD'] as const).map(c => <button key={c} type="button" aria-pressed={cur === c} onClick={() => { setCur(c); save('jf-admin-cur', c); }}>{c === 'USD' ? 'US$' : 'S$'}</button>)}</div>
        <Search />
      </div>
    </>
  );
  if (error) return <>{head}<Problem error={error} /></>;
  if (!d || !o) return <>{head}<Loading /></>;
  const days = byDay(o.runs, range, now);
  const max = Math.max(0.01, ...days.map(b => b.apply + b.question));
  const med = median(o.measured.filter(r => r.kind === 'apply').map(r => r.cost!));
  const change = o.spendBefore ? (o.spend - o.spendBefore) / o.spendBefore : null;
  const label = RANGES.find(([k]) => k === range)![1];
  let rows = o.runs.slice().reverse();
  if (only) rows = rows.filter(r => only.includes(r.id));
  else if (look) rows = rows.filter(r => runTag(r, med));
  const picked = (runId && o.runs.find(r => r.id === runId)) || null;
  const csv = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([runsCsv(rows, d.trips)], { type: 'text/csv' }));
    a.download = `ai-spend-${label.replace(/\s/g, '-').toLowerCase()}.csv`;
    a.click();
  };
  return (
    <>
      {head}
      {o.waiting > 0 && <div className="banner">{o.waiting} {o.waiting === 1 ? 'run hasn\'t' : 'runs haven\'t'} had usage collected yet. The collector fills them in once a day, so they count as not measured, not as zero.</div>}
      <div className="tiles">
        <div className="tile"><div className="k">Spend, {label.toLowerCase()}</div><div className="v">{m(o.spend)}</div><div className="n">{change == null ? `${o.measured.length} of ${o.runs.length} runs measured` : `${change >= 0 ? '↑' : '↓'} ${Math.abs(Math.round(change * 100))}% on the period before`}</div></div>
        <div className="tile"><div className="k">Per Apply now</div><div className="v">{m(o.perApplyMedian)}</div><div className="n">median · 90th pct {m(o.perApplyP90)}</div></div>
        <div className="tile"><div className="k">Per request applied</div><div className="v">{m(o.perRequest)}</div><div className="n">target under {m(0.03)}</div></div>
        <div className="tile"><div className="k">Margin per credit</div><div className={'v' + (o.marginPerCreditSgd != null && o.marginPerCreditSgd < 0 ? ' bad' : '')}>{o.marginPerCreditSgd == null ? '–' : money(o.marginPerCreditSgd / fx, cur, fx)}</div><div className="n">cheapest credit minus avg run</div></div>
        <div className="tile"><div className="k">Cache read share</div><div className={'v' + (o.cache != null && o.cache < 0.6 ? ' bad' : '')}>{o.cache == null ? '–' : pct(o.cache, 1)}</div><div className="n">target 60%+</div></div>
        <div className="tile"><div className="k">Flag or redo rate</div><div className="v">{pct(o.flags + o.redone, o.done)}</div><div className="n">{o.flags} flags, {o.redone} likely redos</div></div>
      </div>
      <div className="grid2">
        <div>
          <section className="card">
            <div className="card-head"><h2>Spend by day, {label.toLowerCase()}</h2>
              <div className="legend"><span><i style={{ background: 'var(--apply)' }} />Apply now</span><span><i style={{ background: 'var(--question)' }} />Questions</span></div></div>
            <div className="chart" role="img" aria-label={`Spend by day, ${label}`}>
              {days.map(b => (
                <div className="col" key={b.day} title={`${b.day}: Apply now ${m(b.apply)}, questions ${m(b.question)}`}>
                  <i style={{ height: `${(b.apply / max) * 100}%`, background: 'var(--apply)' }} />
                  <i style={{ height: `${(b.question / max) * 100}%`, background: 'var(--question)' }} />
                </div>
              ))}
            </div>
            <div className="axis"><span>{days[0]?.day.slice(5)}</span><span>{days[days.length - 1]?.day.slice(5)}</span></div>
            <p className="note">First drafts aren't on the Runs tab yet; they join the chart with the runs table on D1.</p>
          </section>
          <section className="card cream">
            <div className="card-head"><h2>Look into these</h2><span className="hint">daily rule checks · the assistant's weekly read comes in phase 2</span></div>
            {sugg.length ? sugg.map((s, i) => (
              <div className="sugg" key={i}>
                <div><span className={'pill ' + (s.level === 'High' ? 'bad' : s.level === 'Medium' ? 'warn' : '')}>{s.level}</span></div>
                <div><b>{s.title}</b><div style={{ fontSize: 14, color: 'var(--ink-2)' }}>{s.detail}</div></div>
                <div className="save">Could save<b>{s.saving == null ? 'quality' : `about ${m(s.saving, 0)} a month`}</b>
                  {s.runs.length > 0 && <a href="#runs" onClick={() => { setOnly(s.runs); setLook(false); }}>Show {s.runs.length} {s.runs.length === 1 ? 'run' : 'runs'} ›</a>}</div>
              </div>
            )) : <p className="empty">Nothing stands out in this range.</p>}
            <p className="note">The "expense-only runs on Opus" check needs each request's kind, which the Runs tab doesn't hold; it comes with the runs table on D1.</p>
          </section>
        </div>
        <div>
          {picked ? <RunRecord r={picked} d={d} med={med} m={m} /> : (
            <section className="card"><h2>Run record</h2><p className="sub">Tap a run in the table to see its cost against the median, model, steps, requests and where its tokens went.</p></section>
          )}
        </div>
      </div>
      <section className="card" id="runs">
        <div className="card-head"><h2>Runs</h2>
          <div style={{ display: 'flex', gap: 10 }}>
            {only ? <button className="btn small" onClick={() => setOnly(null)}>Show all runs</button>
              : <button className="btn small" aria-pressed={look} onClick={() => setLook(!look)}>{look ? 'Filter: needs a look ✓' : 'Filter: needs a look'}</button>}
            <button className="btn small" onClick={csv}>Download CSV</button>
          </div>
        </div>
        <div className="scroll"><table>
          <thead><tr><th>When</th><th>Kind</th><th>Trip</th><th>Started by</th><th>Model</th><th>Steps</th><th>Requests</th><th>Cost</th><th>Why it's here</th></tr></thead>
          <tbody>{rows.slice(0, more ? 500 : 25).map((r, i) => {
            const tag = runTag(r, med);
            return (
              <tr key={r.id || i} className="click" onClick={() => { location.hash = href('spend', 'run', r.id).slice(1); }}>
                <td>{whenOf(r.t)}</td>
                <td><span className={'pill ' + (r.kind === 'apply' ? 'blue' : 'warn')}>{r.kind === 'apply' ? 'Apply now' : 'Question'}</span></td>
                <td>{d.trips[r.trip] || r.trip}</td>
                <td>{r.email ? <a href={href('person', r.email)} onClick={e => e.stopPropagation()}>{d.people[r.email] || maskEmail(r.email)}</a> : r.name || '—'}</td>
                <td>{r.model || '—'}</td><td>{r.steps ?? '—'}</td><td>{r.rows || '—'}</td><td>{m(r.cost)}</td>
                <td>{tag ? <span className={'pill ' + (tag === 'Not measured' ? '' : 'warn')}>{tag}</span> : <span className="pill good">OK</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>{!rows.length && <p className="empty">No runs in this range.</p>}</div>
        {rows.length > 25 && !more && <button className="btn small" style={{ marginTop: 12 }} onClick={() => setMore(true)}>Show all {Math.min(rows.length, 500)} runs</button>}
        <p className="note">Tap a row to open the run. Since {dayOf(now - d.days * 864e5)} at most. The full tables (by person, by trip, weekly trends) are still on the <a href={STAGE === 'live' ? '/admin/' : '/beta/admin/'}>old spend page</a>.</p>
      </section>
    </>
  );
}
