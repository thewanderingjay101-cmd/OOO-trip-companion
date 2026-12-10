// The Case screen's summary and suggested fix, from the sign-in self-fix rules (shared/selffix.ts) and the case's
// matching records. Rule-based, no model call: the assistant's own read comes in phase 2 (concept page section 6).
import { closestInvite, codeLimitEnds, fixDomainTypo, CODES_PER_HOUR } from '../../../shared/selffix.ts';
import type { CaseData } from '../types.ts';
import { clockOf } from './format.ts';

export type FixId = 'clearLimit' | 'resendInvite' | 'linkEmail' | 'openPerson';

export interface CaseSummary {
  text: string;
  fix: string;
  fixes: FixId[];
  /** The invite the person most likely meant, when the rules found one. */
  meant: string;
}

export function summarise(d: CaseData): CaseSummary {
  const c = d.case;
  const failed = d.records.filter(r => r.where === 'Email log' && r.email === c.email && /fail|bounce|refused/i.test(r.status));
  const limitEnds = codeLimitEnds(d.codeTimes, d.now);
  const limitHit = limitEnds != null || d.records.some(r => r.where === 'Error log' && /codelimit/.test(r.what));
  const onTrip = d.invites.includes(c.email);
  const meant = onTrip ? '' : closestInvite(c.email, d.invites) || fixDomainTypo(c.email);
  const parts: string[] = [];
  const fixes: FixId[] = [];
  let fix = '';

  if (c.source === 'Help' && c.kind === 'access') {
    if (meant && d.invites.includes(meant)) parts.push(`The invite went to ${meant}, but they are typing ${c.email}.`);
    else if (meant) parts.push(`${c.email} looks like a typo for ${meant}.`);
    else if (c.trip && !onTrip) parts.push(`${c.email} isn't on this trip's people list.`);
    else if (onTrip) parts.push(`${c.email} is on the trip.`);
    if (failed.length) parts.push(`${failed.length === 1 ? 'A code email' : failed.length + ' code emails'} to it failed (Email log).`);
    if (limitHit) parts.push(`They reached the code limit (${CODES_PER_HOUR} an hour)${limitEnds ? `, which ends at ${clockOf(limitEnds)}` : ''}.`);
    if (meant) { fix = `ask them to use ${meant}${limitHit ? ', and clear their code limit' : ''}. No credit or trip change needed.`; fixes.push('resendInvite'); }
    else if (c.trip && !onTrip) { fix = 'ask the organiser which email they invited, or link this one to their invite.'; fixes.push('linkEmail'); }
    else if (limitHit) fix = 'clear their code limit so they can ask for a new code now.';
    if (limitHit) fixes.unshift('clearLimit');
  } else if (c.source === 'Flag') {
    parts.push(`A "Not right?" flag on ${c.run ? 'run ' + c.run : 'a finished request'}.`);
    fix = 'open the run, check what it changed, and redo it at no charge if it misread them.';
  } else {
    parts.push(`${d.records.filter(r => r.where === 'Error log').length} matching errors.`);
  }
  if (!parts.length) parts.push('Nothing in the email, error or member records explains it yet.');
  fixes.push('openPerson');
  return { text: parts.join(' '), fix, fixes: [...new Set(fixes)], meant };
}

/** A first reply in the app's voice, for the Reply box. Staff edit it before sending. */
export function draftReply(d: CaseData, s: CaseSummary, staffName: string): string {
  const first = (d.case.name || '').split(/\s+/)[0] || 'there';
  const sign = `${staffName || 'The team'}, Just Follow`;
  if (s.meant && d.trip) return `Hi ${first}, thanks for flagging this. Your invite to ${d.trip.name} went to ${s.meant}. Sign in with that address and the code will arrive in a minute. ${sign}`;
  if (s.meant) return `Hi ${first}, thanks for flagging this. It looks like the address had a typo: try ${s.meant} and the code will arrive in a minute. ${sign}`;
  return `Hi ${first}, thanks for getting in touch. `;
}
