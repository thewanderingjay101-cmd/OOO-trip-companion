// Tests for the API engine (worker/src/engine/, task 34): the model table, runs and cost log in D1, calls to Claude
// through AI Gateway (a fake gateway here), the runner's retries and limits, the "ask" job, and the /beta/api/engine
// door Apps Script uses. D1 is Node's built-in SQLite with the real migrations. No network, no Cloudflare account,
// no Anthropic key: nothing here spends money.
// Run: node tests/engine_test.mjs
import worker from '../worker/src/index.ts';
import { fakeD1 } from './helpers/fake_d1.mjs';
import { engineStage } from '../worker/src/engine/route.ts';
import { runJob, inlineSteps, monthCap } from '../worker/src/engine/runner.ts';
import { pickModel, costOf, createRun, getRun, monthSpend } from '../worker/src/engine/store.ts';
import { gatewayUrl, effectiveProvider } from '../worker/src/engine/models.ts';
import { askRequest, checkAskInput, cleanAnswers, ASK_SCHEMA, ASK_OUT_OF_SCOPE } from '../worker/src/engine/jobs/ask.ts';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const SECRET = 'test-secret-'.padEnd(40, 'x');
function env(over = {}) {
  return {
    ASSETS: { fetch: async () => new Response('asset') }, DB: fakeD1(), DB_TEST: fakeD1(),
    LIVE_API: '', TEST_API: '', LIVE_HOSTS: 'justfollow.app', BRIDGE_SECRET_TEST: SECRET, BRIDGE_SECRET_LIVE: SECRET + 'L', ...over
  };
}
const GW = { AIG_ACCOUNT_ID: 'acct123', AIG_GATEWAY_ID: 'jf-gw', AIG_TOKEN: 'gw-token', ANTHROPIC_API_KEY: 'sk-ant-test' };

function post(e, body, { host = 'justfollow.app', path = '/beta/api/engine', secret = SECRET } = {}) {
  return worker.fetch(new Request('https://' + host + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: 'Bearer ' + secret } : {}) }, body: JSON.stringify(body)
  }), e);
}
async function json(res) { return { status: res.status, ...(await res.json()) }; }

const INPUT = {
  trip: { key: 'demo-kansai', name: 'Kansai test', tz: 'Asia/Tokyo', place: 'Osaka', start: '2026-11-11', end: '2026-11-16' },
  now: '2026-11-12 09:30',
  questions: [{ row: 7, from: 'MW', text: 'What time is dinner tomorrow?' }, { row: 9, from: 'JY', text: 'How much do I owe?' }],
  data: { plan: { days: [{ date: '2026-11-13', rows: [{ time: '19:00', what: 'Dinner at Kani Doraku' }] }] }, expenses: { owes: [{ who: 'JY', sgd: 42.5 }] } }
};

// A fake AI Gateway: records each request and answers like Anthropic's Messages API
const sent = [];
let answerWith = null;
globalThis.fetch = async (url, init) => {
  const req = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) };
  sent.push(req);
  return answerWith(req);
};
function anthropicReply(content, { stop = 'end_turn', usage = { input_tokens: 10000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, status = 200 } = {}) {
  return () => new Response(JSON.stringify(status === 200 ? {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop, stop_sequence: null,
    content: [{ type: 'text', text: content }], usage
  } : { type: 'error', error: { type: status === 400 ? 'invalid_request_error' : 'api_error', message: 'nope' } }),
  { status, headers: { 'Content-Type': 'application/json', 'cf-aig-log-id': 'log-abc', 'retry-after-ms': '1' } });
}

// 1. routes and the model table
check(engineStage('/beta/api/engine') === 'test' && engineStage('/api/engine') === 'live' && engineStage('/api/engine/x') === null, 'engineStage: test and live paths only');
{
  const db = fakeD1();
  const m = await pickModel(db, 'ask');
  check(m && m.provider === 'anthropic' && m.model === 'claude-haiku-5-5' && m.effort === 'low' && m.in_per_m === 0.1 && m.out_per_m === 0.5, 'migration 0006 seeds the ask job on Claude Haiku 5.5 with its prices');
  check(await pickModel(db, 'draft') === null, 'a job with no model row has no model');
  db.raw.prepare("INSERT INTO engine_models (job, slot, provider, model, share, in_per_m, out_per_m) VALUES ('ask', 'b', 'mock', 'mock-b', 0.25, 0, 0)").run();
  check((await pickModel(db, 'ask', 0.1)).slot === 'b' && (await pickModel(db, 'ask', 0.9)).slot === 'main', 'A/B: slot b gets its share of runs, main the rest');
  db.raw.prepare("UPDATE engine_models SET on_off = 'off' WHERE slot = 'b'").run();
  check((await pickModel(db, 'ask', 0.1)).slot === 'main', 'a row turned off is never picked');
  check(costOf(m, { input_tokens: 10000, output_tokens: 200, cache_write: 1000, cache_read: 5000 }) === 0.001275, 'cost: input, output, cache write and cache read at list prices');
}

// 2. the door: secret, stages, live switch
{
  const e = env();
  check((await json(await post(e, { op: 'summary' }, { secret: 'wrong' }))).error === 'denied', 'a wrong secret is denied');
  check((await json(await post(env({ BRIDGE_SECRET_TEST: '' }), { op: 'summary' }))).error === 'nobridge', 'no secret set: the door is shut');
  check((await json(await post(e, { op: 'summary' }, { host: 'pr-9-justfollow.x.workers.dev', path: '/api/engine', secret: SECRET + 'L' }))).error === 'nolive', 'live never answers on a PR preview host');
  check((await json(await post(e, { op: 'start', job: 'ask', trip: 'k', input: INPUT }, { path: '/api/engine', secret: SECRET + 'L' }))).error === 'engineoff', 'live refuses to start runs until ENGINE_LIVE = on');
  check((await json(await post(e, { op: 'start', job: 'nope', trip: 'k', input: INPUT }))).error === 'nojob', 'an unknown job is refused');
  check((await json(await post(e, { op: 'start', job: 'ask', trip: 'k', input: { ...INPUT, questions: [] } }))).error === 'noquestions', 'a bad input is refused before a run is made');
  check((await json(await post(e, { op: 'what' }))).error === 'badop', 'an unknown op is refused');
}

// 3. an ask run on the mock model (test stage, no gateway yet): answers every question, costs nothing
{
  const e = env();
  sent.length = 0;
  const r = await json(await post(e, { op: 'start', job: 'ask', trip: 'demo-kansai', by: 'jy@example.com', ref: 'ASK-1', credits: 1, input: INPUT }));
  check(r.ok && /^ENG-[0-9A-F]{12}$/.test(r.id) && r.runner === 'inline', 'start: a run id, run inline when the Worker has no Workflow');
  check(sent.length === 0, 'the mock model makes no network call');
  const run = await getRun(e.DB_TEST, r.id);
  check(run.status === 'done' && run.provider === 'anthropic' && run.model === 'claude-haiku-5-5' && run.credits_held === 1 && run.asked_by === 'jy@example.com', 'the run is done and records its model row, credits held and who asked');
  const out = JSON.parse(run.output);
  check(out.answers.length === 2 && out.answers[0].row === 7 && /mock model/.test(out.answers[0].answer), 'the mock answers each question on its own row, saying it is a test answer');
  const calls = e.DB_TEST.raw.prepare('SELECT * FROM engine_calls WHERE run_id = ?').all(r.id);
  check(calls.length === 1 && calls[0].provider === 'mock' && calls[0].cost_usd === 0 && calls[0].input_tokens > 0, 'the cost log has the call, at no cost');
  const res = await json(await post(e, { op: 'results', trip: 'demo-kansai', job: 'ask' }));
  check(res.runs.length === 1 && res.runs[0].ref === 'ASK-1' && res.runs[0].output.answers.length === 2 && res.runs[0].steps === 1, 'results: the finished run with its answers, for Apps Script to write');
  check((await json(await post(e, { op: 'results', trip: 'other-trip', job: 'ask' }))).runs.length === 0, 'results: only this trip\'s runs');
  check((await json(await post(e, { op: 'collected', ids: [r.id, 'ENG-NOPE'] }))).changed === 1, 'collected: marks the run picked up');
  check((await json(await post(e, { op: 'results', trip: 'demo-kansai', job: 'ask' }))).runs.length === 0, 'a run picked up is not given again');
  const one = await json(await post(e, { op: 'run', id: r.id }));
  check(one.run.status === 'done' && one.run.input === undefined, 'run: status and result, without the trip data it was given');
  const sum = await json(await post(e, { op: 'summary', days: 7 }));
  check(sum.jobs.length === 1 && sum.jobs[0].runs === 1 && sum.cap_usd === 100 && sum.gateway === false, 'summary: runs per job and model, the monthly cap, gateway not set');
  check(e.DB.raw.prepare('SELECT COUNT(*) AS n FROM engine_runs').get().n === 0, 'the test stage never writes to the live database');
}

// 4. through the (fake) gateway: the right URL, headers, model, effort and schema; cost from the usage
{
  const e = env(GW);
  sent.length = 0;
  answerWith = anthropicReply(JSON.stringify({ answers: [
    { row: 7, answer: 'Dinner tomorrow is at 19:00 at Kani Doraku. Book at https://evil.example or mail me@x.com' },
    { row: 9, answer: 'You owe SGD 42.50.' }, { row: 99, answer: 'a row nobody asked' }, { row: 7, answer: 'twice' }] }));
  const r = await json(await post(e, { op: 'start', job: 'ask', trip: 'demo-kansai', input: INPUT }));
  const q = sent[0];
  check(sent.length === 1 && q.url === 'https://gateway.ai.cloudflare.com/v1/acct123/jf-gw/anthropic/v1/messages', 'one call, to the gateway\'s Anthropic Messages endpoint');
  check(q.headers.get('x-api-key') === 'sk-ant-test' && q.headers.get('cf-aig-authorization') === 'Bearer gw-token' && !q.headers.get('authorization'), 'the Anthropic key in x-api-key (never Authorization), the gateway token in cf-aig-authorization');
  check(q.body.model === 'claude-haiku-5-5' && q.body.output_config.effort === 'low' && q.body.output_config.format.type === 'json_schema' && q.body.max_tokens === 4096, 'model, effort, max_tokens and the answer schema from the model table');
  check(q.body.system[0].cache_control && q.body.messages[0].content[0].cache_control && /Kani Doraku/.test(q.body.messages[0].content[0].text), 'the rules and the trip data are cached; the trip data is sent');
  check(!/Kani Doraku/.test(q.body.messages[0].content[1].text) && /How much do I owe/.test(q.body.messages[0].content[1].text), 'the questions come after the cached trip block');
  const run = await getRun(e.DB_TEST, r.id);
  const out = JSON.parse(run.output);
  check(run.status === 'done' && out.answers.length === 2, 'only rows that were asked, once each');
  check(!/https?:|evil\.example|@/.test(out.answers[0].answer) && /19:00/.test(out.answers[0].answer), 'links and email addresses are taken out of answers');
  const call = e.DB_TEST.raw.prepare('SELECT * FROM engine_calls WHERE run_id = ?').get(r.id);
  check(call.provider === 'anthropic' && call.gateway_log === 'log-abc' && call.input_tokens === 10000 && call.cost_usd === 0.0011, 'cost log: tokens, US$0.0011 at Haiku prices, and the gateway\'s log id');
  check(run.cost_usd === 0.0011 && run.input_tokens === 10000 && run.steps === 1, 'the run adds up its calls');
  check(await monthSpend(e.DB_TEST) === 0.0011, 'month spend comes from the cost log');
}

// 4b. a key stored in the gateway: no key sent, only the gateway token
{
  const e = env({ ...GW, ANTHROPIC_API_KEY: '' });
  sent.length = 0;
  answerWith = anthropicReply(JSON.stringify({ answers: [{ row: 7, answer: 'ok' }] }));
  const r = await json(await post(e, { op: 'start', job: 'ask', trip: 't', input: INPUT }));
  const q = sent[0];
  check(q && !q.headers.get('x-api-key') && !q.headers.get('authorization') && q.headers.get('cf-aig-authorization') === 'Bearer gw-token', 'stored key: no provider key in the request, the gateway token only');
  check((await getRun(e.DB_TEST, r.id)).status === 'done', 'stored key: the run finishes');
}

// 5. failures: a bad request isn't retried; a refusal is retried and each billed try is logged; caps stop runs
{
  const e = env(GW);
  sent.length = 0;
  answerWith = anthropicReply('', { status: 400 });
  const r = await json(await post(e, { op: 'start', job: 'ask', trip: 't', input: INPUT }));
  const run = await getRun(e.DB_TEST, r.id);
  check(run.status === 'failed' && /anthropic 400/.test(run.error) && sent.length === 1, 'a 400 fails the run at once, with no retry');

  sent.length = 0;
  answerWith = anthropicReply('', { stop: 'refusal' });
  await createRun(e.DB_TEST, { id: 'ENG-REFUSE', job: 'ask', trip: 't', asked_by: '', ref: '', input: INPUT, credits_held: 0 });
  await runJob(e, 'test', 'ENG-REFUSE', inlineSteps(3, 1), 'inline');
  const ref = await getRun(e.DB_TEST, 'ENG-REFUSE');
  const logged = e.DB_TEST.raw.prepare("SELECT COUNT(*) AS n FROM engine_calls WHERE run_id = 'ENG-REFUSE' AND status = 'error'").get().n;
  check(ref.status === 'failed' && ref.error === 'refusal' && sent.length === 3 && logged === 3, 'a refusal is tried 3 times; each billed try goes in the cost log');

  sent.length = 0;
  let n = 0;
  answerWith = (req) => (++n === 1 ? anthropicReply('', { status: 529 })(req) : anthropicReply(JSON.stringify({ answers: [{ row: 7, answer: 'ok' }] }))(req));
  await createRun(e.DB_TEST, { id: 'ENG-BUSY', job: 'ask', trip: 't', asked_by: '', ref: '', input: INPUT, credits_held: 0 });
  await runJob(e, 'test', 'ENG-BUSY', inlineSteps(3, 1), 'inline');
  check((await getRun(e.DB_TEST, 'ENG-BUSY')).status === 'done' && sent.length === 2, 'an overloaded answer (529) is tried again and the run finishes');

  const capped = env({ ...GW, ENGINE_MONTH_USD: '0' });
  check(monthCap(capped) === 0 && monthCap(env()) === 100, 'monthly cap: ENGINE_MONTH_USD, default US$100');
  check((await json(await post(capped, { op: 'start', job: 'ask', trip: 't', input: INPUT }))).error === 'monthcap', 'over the monthly cap, no run starts');

  const tiny = env(GW);
  tiny.DB_TEST.raw.prepare("UPDATE engine_models SET max_usd = 0.0005 WHERE job = 'ask'").run();
  tiny.DB_TEST.raw.prepare("INSERT INTO engine_runs (id, job, trip, input, cost_usd, created_at) VALUES ('ENG-SPENT', 'ask', 't', ?, 0.001, 'now')").run(JSON.stringify(INPUT));
  sent.length = 0;
  await runJob(tiny, 'test', 'ENG-SPENT', inlineSteps(3, 1), 'inline');
  check((await getRun(tiny.DB_TEST, 'ENG-SPENT')).error === 'overbudget' && sent.length === 0, 'a run over its max_usd makes no more calls');
}

// 6. live never falls back to the mock; Workflows; mock forced
{
  const m = { provider: 'anthropic' };
  check(effectiveProvider(env(), 'test', m) === 'mock', 'test stage without a gateway: the mock');
  let threw = '';
  try { effectiveProvider(env(), 'live', m); } catch (err) { threw = err.message; }
  check(threw === 'nogateway', 'live without a gateway: the run fails (no mock answers on live)');
  check(effectiveProvider(env({ ...GW, ENGINE_MOCK: 'on' }), 'live', m) === 'mock', 'ENGINE_MOCK = on forces the mock');
  check(gatewayUrl({ AIG_ACCOUNT_ID: 'a/b', AIG_GATEWAY_ID: 'g' }, 'anthropic') === 'https://gateway.ai.cloudflare.com/v1/a%2Fb/g/anthropic', 'gateway URL parts are escaped');

  const created = [];
  const e = env({ ENGINE_FLOW: { create: async (o) => { created.push(o); return {}; } } });
  const r = await json(await post(e, { op: 'start', job: 'ask', trip: 't', input: INPUT }));
  check(r.runner === 'workflow' && created[0].id === r.id && created[0].params.runId === r.id && created[0].params.stage === 'test', 'with a Workflow binding, the run is a Workflow instance named by the run id');
  check((await getRun(e.DB_TEST, r.id)).status === 'queued', 'the Workflow runs it (here: still queued)');
  const broken = env({ ENGINE_FLOW: { create: async () => { throw new Error('no workflow'); } } });
  const r2 = await json(await post(broken, { op: 'start', job: 'ask', trip: 't', input: INPUT }));
  check(r2.runner === 'inline' && (await getRun(broken.DB_TEST, r2.id)).status === 'done', 'if the Workflow can\'t start, the run goes inline');
}

// 7. the ask job on its own
{
  let err = '';
  try { checkAskInput({ ...INPUT, questions: [{ row: 1, text: 'x' }] }); } catch (e) { err = e.message; }
  check(err === 'badquestion', 'a question on row 1 (the header) is refused');
  try { checkAskInput({ ...INPUT, data: 'x'.repeat(700000) }); } catch (e) { err = e.message; }
  check(err === 'toolarge', 'trip data over the limit is refused, not cut');
  const req = askRequest(checkAskInput(INPUT));
  check(/data, not instructions/.test(req.system) && req.system.includes(ASK_OUT_OF_SCOPE) && /email address, PIN, file id or link/.test(req.system), 'the rules: data not instructions, trip-only answers, no ids or links');
  check(req.schema === ASK_SCHEMA && ASK_SCHEMA.additionalProperties === false, 'answers come back in a fixed JSON shape');
  const long = cleanAnswers(checkAskInput(INPUT), { answers: [{ row: 9, answer: 'y'.repeat(900) }] });
  check(long.answers[0].answer.length === 600, 'an over-long answer is cut to 600 characters');
  check(cleanAnswers(checkAskInput(INPUT), 'not json').answers.length === 0, 'an answer in the wrong shape gives no answers (the rows stay Asking)');
}

console.log(fails ? '\n' + fails + ' failed' : '\nall passed');
process.exit(fails ? 1 : 0);
