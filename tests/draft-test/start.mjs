// Temporary (PR 71): starts one "Plan it for me" first draft on the TEST backend as the Beta QA account,
// with the same brief every time, so the draft task's cost can be compared between models. Removed before merge.
const api = process.env.TEST_API, run = process.env.RUN || 'A';
// the secret may hold the whole /beta/ link (…&st=<code>): keep only the 64-character code, as tests/beta_qa.mjs does
const session = ((/(?:^|st=)([a-f0-9]{64})(?![a-f0-9])/i.exec(String(process.env.QA_SESSION || '').trim()) || [])[1] || '').toLowerCase();
if (!api || !session) { console.log('TEST_API or BETA_QA_SESSION missing'); process.exit(1); }
const fs = await import('node:fs');
const cfg = JSON.parse(fs.readFileSync('tests/draft-test/run.json', 'utf8'));
async function call(fn, args) {
  const r = await fetch(api, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn, args }) });
  return r.json().catch(() => ({ ok: false, error: 'http ' + r.status }));
}
// "open": opens each trip's inbox as the organiser, which is what makes the app write a Plan ready draft into the doc
if (Array.isArray(cfg.open)) {
  const lines = [];
  // another PR can redeploy the shared test backend: keep trying (up to 15 minutes) until the row is no longer Plan ready
  for (const key of cfg.open) {
    let last = '';
    for (let i = 0; i < 15; i++) {
      const j = await call('getInbox', [key, 's:' + session, '']);
      const rows = j.ok ? JSON.parse(j.result) : [];
      const st = (rows[0] && rows[0].status) || '';
      last = j.ok ? 'status ' + st : 'failed, ' + j.error;
      if (j.ok && st.toLowerCase() === 'done') break;
      await new Promise((r) => setTimeout(r, 60000));
    }
    lines.push(key + ': ' + last);
  }
  const out = 'Open: ' + lines.join(' | ');
  console.log(out); fs.writeFileSync(process.env.OUT || 'draft-test.txt', out);
  process.exit(0);
}
const spec = {
  name: 'Seoul draft test ' + run, place: 'South Korea', start: '2027-04-08', end: '2027-04-11',
  local: 'KRW', currency: 'SGD', tz: 'Asia/Seoul', invite: false, access: 'signin', pin: '',
  people: [{ name: 'JY', label: 'JY', email: '', group: '' }, { name: 'MW', label: 'MW', email: '', group: '' }],
  draft: { mode: 'plan', text: '', brief: { pace: 'balanced', likes: ['Food', 'Cafes', 'Shopping', 'History'],
    musts: 'Gyeongbokgung Palace, Bukchon Hanok Village, a Korean BBQ dinner', food: 'Love local markets and good coffee',
    budget: '$$', notes: 'Arrive 9am on day 1, fly out 6pm on the last day. Stay in Myeongdong.' } }
};
const res = await fetch(api, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
  body: JSON.stringify({ fn: 'createTrip', args: [session, JSON.stringify(spec), null] }) });
const j = await res.json().catch(() => ({}));
const out = j.ok ? 'Run ' + run + ': trip made, draft ' + (JSON.parse(j.result).draft || '(none)') : 'Run ' + run + ': failed, ' + (j.error || res.status);
console.log(out);
await import('node:fs').then(fs => fs.writeFileSync(process.env.OUT || 'draft-test.txt', out));
if (!j.ok) process.exit(1);
