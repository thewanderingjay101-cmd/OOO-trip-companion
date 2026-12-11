// Sign-in self-fix rules (shared/selffix.ts). Run: npm test (node --test, types stripped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closestInvite, codeLimitEnds, editDistance, fixDomainTypo, selfFix } from '../../shared/selffix.ts';

const H = 3600e3, T = Date.UTC(2026, 11, 10, 12, 0);  // 8 PM Singapore

test('edit distance counts a swapped pair as one slip', () => {
  assert.equal(editDistance('gmial.com', 'gmail.com'), 1);
  assert.equal(editDistance('abc', 'abc'), 0);
  assert.equal(editDistance('', 'ab'), 2);
});

test('a common domain typo is fixed, a real other domain is left alone', () => {
  assert.equal(fixDomainTypo('Mei@Gmial.com'), 'mei@gmail.com');
  assert.equal(fixDomainTypo('mei@hotmal.com'), 'mei@hotmail.com');
  assert.equal(fixDomainTypo('mei@gmail.com'), '');
  assert.equal(fixDomainTypo('mei@company.com'), '');
  assert.equal(fixDomainTypo('mei@mail.com'), '', 'mail.com is a real provider, not a typo of gmail.com');
});

test('the closest invite: a shortened name or one slip, same domain, never a guess between two', () => {
  const inv = ['mei.tan@work.com', 'sam@work.com', 'org@gmail.com'];
  assert.equal(closestInvite('mei.t@work.com', inv), 'mei.tan@work.com');
  assert.equal(closestInvite('mei.tna@work.com', inv), 'mei.tan@work.com');
  assert.equal(closestInvite('mei.tan@gmail.com', inv), '', 'a different domain is a different address');
  assert.equal(closestInvite('zed@work.com', inv), '');
  assert.equal(closestInvite('jo@x.com', ['jon@x.com', 'joe@x.com']), '', 'two equally close: no guess');
  assert.equal(closestInvite('mei.tan@work.com', inv), '', 'already the invited address');
});

test('the code limit ends an hour after the oldest of the last 5 codes', () => {
  const asks = [T - 50 * 60e3, T - 40 * 60e3, T - 30 * 60e3, T - 20 * 60e3, T - 10 * 60e3];
  assert.equal(codeLimitEnds(asks, T), T + 10 * 60e3);
  assert.equal(codeLimitEnds(asks.slice(1), T), null, '4 codes: not limited');
  assert.equal(codeLimitEnds([T - 2 * H, ...asks.slice(1)], T), null, 'a code over an hour ago no longer counts');
});

test('selfFix: a bounced code offers the invited address', () => {
  const f = selfFix({ kind: 'bounced', typed: 'mei.t@work.com', invited: ['mei.tan@work.com'] });
  assert.deepEqual(f.action, { kind: 'useEmail', email: 'mei.tan@work.com' });
  assert.match(f.message, /Did you mean that one\?/);
  assert.equal(f.handOver, false);
});

test('selfFix: a bounce with no match hands over and never names other people', () => {
  const f = selfFix({ kind: 'bounced', typed: 'zed@work.com', invited: ['mei.tan@work.com'] });
  assert.equal(f.handOver, true);
  assert.doesNotMatch(f.message, /mei\.tan/);
});

test('selfFix: the code limit and a lock say when they end, in the person\'s time zone', () => {
  const asks = [1, 2, 3, 4, 5].map(i => T - (60 - i * 10) * 60e3);
  const c = selfFix({ kind: 'codelimit', requestedAt: asks, now: T }, 'Asia/Singapore');
  assert.match(c.message, /at 8:10 PM/);
  const l = selfFix({ kind: 'locked', until: T + H, now: T, tz: 'Asia/Tokyo' });
  assert.match(l.message, /at 10:00 PM/);
  assert.equal(l.handOver, false);
  const long = selfFix({ kind: 'lockedlong', until: T + 24 * H, now: T, tz: 'Asia/Singapore', trip: true });
  assert.equal(long.handOver, true);
  assert.match(long.message, /organiser has been told/);
  assert.match(selfFix({ kind: 'locked', until: T - 1, now: T, tz: 'UTC' }).message, /ended/);
});
