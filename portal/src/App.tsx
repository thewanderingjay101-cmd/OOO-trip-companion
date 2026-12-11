import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, APP_HOME, call, sessionToken, STAGE } from './api.ts';
import type { SearchResult, StaffMe, TodayData } from './types.ts';
import { counts } from './lib/queue.ts';
import { initials } from './lib/format.ts';
import { Today } from './screens/Today.tsx';
import { CaseScreen } from './screens/Case.tsx';
import { PersonScreen } from './screens/Person.tsx';
import { PeopleScreen } from './screens/People.tsx';
import { SpendScreen } from './screens/Spend.tsx';
import { AuditScreen } from './screens/Audit.tsx';

/** Hash routes, so the static files need no server rewrites: #/today, #/cases, #/case/JF-…, #/person/<email>, #/spend */
export function useRoute(): string[] {
  const read = () => (location.hash.replace(/^#\/?/, '') || 'today').split('/').map(decodeURIComponent);
  const [r, setR] = useState(read);
  useEffect(() => {
    const on = () => { setR(read()); window.scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return r;
}

export const href = (...parts: string[]) => '#/' + parts.map(encodeURIComponent).join('/');

/** Loads a server call; re-runs when deps change. A reload keeps showing the last answer until the new one arrives. */
export function useCall<T>(fn: string, args: unknown[]): { data: T | null; error: ApiError | null; reload: () => void; set: (d: T) => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [n, setN] = useState(0);
  const key = JSON.stringify(args);
  const [shown, setShown] = useState(fn + key);
  useEffect(() => {
    let live = true;
    if (shown !== fn + key) { setData(null); setShown(fn + key); }
    setError(null);
    call<T>(fn, ...args)
      .then(d => { if (live) setData(d); })
      .catch(e => { if (live) setError(e instanceof ApiError ? e : new ApiError('network')); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fn, key, n]);
  return { data, error, reload: () => setN(x => x + 1), set: setData };
}

const Duck = () => (
  <svg width="40" height="24" viewBox="0 0 92 54" aria-hidden="true">
    <ellipse cx="28" cy="38" rx="20" ry="12" fill="#F6B92B" /><circle cx="44" cy="22" r="10" fill="#F6B92B" /><path d="M53 20l10 3l-10 3z" fill="#F2643D" />
    <circle cx="47" cy="19" r="2.2" fill="#1B2340" /><ellipse cx="70" cy="44" rx="10" ry="6" fill="#F6B92B" /><circle cx="77" cy="36" r="5" fill="#F6B92B" /><path d="M81 34.5l7 1.5l-7 2z" fill="#F2643D" />
  </svg>
);

export function Problem({ error, what }: { error: ApiError; what?: string }) {
  const m: Record<string, [string, ReactNode]> = {
    signin: ['Sign in first', <>Open <a href={APP_HOME}>{STAGE === 'live' ? 'Just Follow' : 'Just Follow beta'}</a> on this browser and sign in with your staff email, then come back here.</>],
    notstaff: ['Staff only', `This portal is for the Just Follow team. Your email isn't on the staff list (script property ADMIN_EMAILS, or ADMIN_EMAIL, on the ${STAGE} backend).`],
    nolive: ['Live data opens only at justfollow.app', <>This copy is a preview, which never reaches live data. Use <a href="/beta/ops/">the beta portal</a> here, or <a href="https://justfollow.app/ops/">justfollow.app/ops/</a> for live.</>],
    notadmin: ['Staff only', 'Your email isn\'t on the admin list (ADMIN_EMAILS).'],
    nothing: ['Not found', `There's no ${what || 'record'} with that reference.`],
    noserver: ['Backend not set up', 'This stage has no backend link yet.'],
    bademail: ['Not an email', 'That doesn\'t look like an email address.']
  };
  const [h, p] = m[error.code] || ['Couldn\'t load', `The server said "${error.code}"${error.ref ? ` (Ref ${error.ref})` : ''}. Reload to try again.`];
  return <div className="card"><h2>{h}</h2><p className="sub">{p}</p></div>;
}

export function Loading() {
  return <p className="sub">Loading…</p>;
}

export function Search() {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchResult[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setRes([]); return; }
    const t = setTimeout(() => { call<{ results: SearchResult[] }>('opsSearch', q.trim()).then(r => setRes(r.results)).catch(() => setRes([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  // trips and errors get their own screens in phase 2; until then they show but don't open
  const go = (r: SearchResult) => r.kind === 'person' ? href('person', r.id) : r.kind === 'case' ? href('case', r.id) : undefined;
  return (
    <div className="search" role="search">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
      <input value={q} onChange={e => setQ(e.target.value)} onBlur={() => setTimeout(() => setRes([]), 200)} placeholder="Search people, trips, JF- refs" aria-label="Search" />
      {res.length > 0 && (
        <ul>
          {res.map(r => (
            <li key={r.kind + r.id}><a href={go(r)} onClick={() => setQ('')}><b>{r.label}</b><small>{r.kind === 'trip' ? 'Trip' : r.kind === 'person' ? 'Person' : r.kind === 'case' ? 'Case' : 'Error'} · {r.sub}{go(r) ? '' : ' · its screen comes later'}</small></a></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Nav({ route, today }: { route: string[]; today: TodayData | null }) {
  const now = today?.now ?? Date.now();
  const c = today ? counts(today.items, now) : null;
  const at = route[0] === 'case' ? 'cases' : route[0] === 'person' ? 'people' : route[0];
  const item = (id: string, label: string, n?: number) => (
    <a key={id} href={href(id)} className={at === id ? 'on' : ''} aria-current={at === id ? 'page' : undefined}>{label}{n ? <span className="count">{n}</span> : null}</a>
  );
  const later = (label: string, tag?: string) => <span key={label} className="off" title="Comes in a later phase">{label}{tag ? <span className="tag">{tag}</span> : null}</span>;
  return (
    <nav className="nav" aria-label="Portal">
      {item('today', 'Today', c?.all)}
      {item('cases', 'Cases', c?.cases)}
      {item('people', 'People')}
      {later('Trips')}
      {later('Concierge')}
      {later('Orders', 'PILOT')}
      {later('Operators', 'PILOT')}
      {later('Errors')}
      {item('spend', 'Spend')}
      {item('audit', 'Audit')}
    </nav>
  );
}

export function App() {
  const route = useRoute();
  const [me, setMe] = useState<StaffMe | null>(null);
  const [err, setErr] = useState<ApiError | null>(sessionToken() ? null : new ApiError('signin'));
  const today = useCall<TodayData>('opsToday', []);
  // back on Today or Cases after acting on a case: fetch the queue again so owners and closed items are current
  const at = route[0] || 'today';
  const [lastAt, setLastAt] = useState(at);
  useEffect(() => {
    if (at !== lastAt) { setLastAt(at); if (at === 'today' || at === 'cases' || at === 'audit') today.reload(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  useEffect(() => {
    if (!sessionToken()) return;
    call<StaffMe>('staffMe').then(setMe).catch(e => setErr(e instanceof ApiError ? e : new ApiError('network')));
  }, []);

  if (err) return <div className="center"><Problem error={err} /></div>;
  if (!me) return <div className="center"><Loading /></div>;

  let screen: ReactNode;
  switch (route[0]) {
    case 'case': screen = <CaseScreen refId={route[1] || ''} me={me} />; break;
    case 'person': screen = <PersonScreen email={route[1] || ''} me={me} />; break;
    case 'people': screen = <PeopleScreen />; break;
    case 'spend': screen = <SpendScreen runId={route[1] === 'run' ? route[2] || '' : ''} />; break;
    case 'cases': screen = <Today me={me} state={today} cases />; break;
    case 'audit': screen = <AuditScreen />; break;
    default: screen = <Today me={me} state={today} />;
  }
  return (
    <div className="shell">
      <aside className="side">
        <a className="brand" href={href('today')}><Duck /><span><b>Just Follow</b><small>OPS PORTAL{STAGE === 'test' ? ' · BETA' : ''}</small></span></a>
        <Nav route={route} today={today.data} />
        <div className="me">
          <div className="who"><span className="avatar">{initials(me.name, me.email)}</span><span><b>{me.name || me.email}</b>{me.role}</span></div>
          <div className="env">{me.env === 'test' ? 'Test backend' : 'Live backend'} · <a href={APP_HOME}>{me.env === 'test' ? 'open the beta' : 'open the app'}</a></div>
        </div>
      </aside>
      <main className="main">
        {STAGE === 'test' && <div className="stage-strip">Beta portal: test backend and beta data. Live is at <a href="https://justfollow.app/ops/">justfollow.app/ops/</a>.</div>}
        {screen}
      </main>
    </div>
  );
}
