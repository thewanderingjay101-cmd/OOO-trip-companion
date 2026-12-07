/**
 * Get help (upgrade task 17, slim beta version: no admin console yet).
 *
 * The page asks one question first and sends kind:
 *   access  "Someone can't get in"     -> the trip's organiser (by email), with a copy in the Support tab
 *   bug     "Something isn't working"  -> the Just Follow team: script property ADMIN_EMAIL, with a copy in the Support tab
 * ("A question about the plan" never reaches the server: the page opens the chat bar instead.)
 *
 * Every request gets a reference (JF-XXXXXX, the same shape as error references) and a row in the private Support tab
 * of the Members sheet: time, kind, trip, who (name and email if signed in), the message and the details the page
 * showed the person before sending (trip, how they signed in, phone, app version, last error reference). Claude reads
 * the Support and Error log tabs when asked. Works without a trip too (from the sign-in screen), so a person who
 * can't get in can still ask.
 */
var HELP_PER_HOUR = 20;  // help requests from everyone together per hour
// Help from someone not signed in is emailed at most this many times a day, all together (code review, JY 7 Dec 2026):
// anyone can send it, and every email counts toward the app's daily email allowance. Past it the request is still kept
// in the Support tab, just not emailed. Help from a signed-in person is always emailed (within the allowance).
var HELP_ANON_EMAILS_PER_DAY = 10;

/** Text without web addresses (http, www, or anything shaped like a domain), so an email we send can't carry a link. */
function noLinks_(t) {
  return String(t || '').replace(/\b(?:https?:\/\/|www\.)\S*/gi, '[link removed]')
    .replace(/(?<![@.\w-])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|app|co|me|ly|link|xyz|info|biz|site|online|top|click|sg|my|id|vn|jp|uk|us)\b\S*/gi, '[link removed]');
}

function sendHelp(key, cred, kind, text, details, replyTo) {
  kind = kind === 'access' ? 'access' : 'bug';
  text = String(text || '').trim().slice(0, 1500);
  if (!text) throw new Error('empty');
  rateLimit_('help-rate', HELP_PER_HOUR, 3600, 'busy');
  var trip = null, who = { email: '', name: '' };
  if (key) {
    trip = findTrip_(String(key));
    // the person may be writing because they can't get in, so a failed check is fine: we just don't vouch for them
    if (trip && cred) { try { checkAccess_(trip.key, cred); if (ACCESS && ACCESS.kind === 'session') who = { email: ACCESS.email, name: ACCESS.name || '' }; } catch (err) { /* not signed in */ } }
  }
  var reply = who.email || normEmail_(replyTo);
  // Not signed in, anyone can send this, to any trip's organiser, from hello@ (code review, JY 7 Dec 2026). So the
  // email never carries a link, the address they typed is shown as not checked, and Reply goes to the team instead.
  if (!who.email) text = noLinks_(text);
  var ref = errorRef_();
  var admin = normEmail_(PropertiesService.getScriptProperties().getProperty('ADMIN_EMAIL'));
  var to = kind === 'access' && trip && trip.organiser ? trip.organiser : admin;
  var det = String(details || '').slice(0, 1500);
  var status = 'New';
  if (to && !who.email) {
    try { rateLimit_('help-anon-mail', HELP_ANON_EMAILS_PER_DAY, 86400, 'toomany'); }
    catch (err) { to = ''; status = 'Not emailed (help without sign-in: ' + HELP_ANON_EMAILS_PER_DAY + ' a day)'; }
  }
  if (to) {
    try {
      sendEmail_({ to: to, kind: 'help', trip: trip ? trip.key : '', replyTo: who.email || (to === admin ? reply : ''),
        subject: (kind === 'access' ? 'Can\'t get in' : 'Help request') + (trip ? ' · ' + trip.name : '') + ' · ' + ref,
        text: (kind === 'access' ? 'Someone needs help getting into ' + (trip ? trip.name : 'a trip') + '.' : 'A Just Follow help request.') +
          '\n\n"' + text + '"\n\nFrom: ' + (who.name ? who.name + ' ' : '') + (reply || 'no email given') +
          (who.email ? ' (signed in)' : ' (not signed in, so we couldn\'t check this email is theirs)') +
          '\nReference: ' + ref + '\n\nDetails: ' + (who.email ? det : noLinks_(det)) +
          (who.email ? '\n\nPress Reply to answer them at ' + reply + '.' :
            '\n\nIf you know who this is, contact them the way you usually do. Never send a PIN or a sign-in code to an address you don\'t know.') });
    } catch (err) { status = 'Email not sent (' + err.message + ')'; }
  } else if (status === 'New') status = 'No ' + (kind === 'access' ? 'organiser or ' : '') + 'ADMIN_EMAIL set';
  membersAppend_('Support', { 'Time': nowText_(), 'Ref': ref, 'Kind': kind, 'Trip': trip ? trip.key : String(key || '').slice(0, 64),
    'Name': who.name, 'Email': reply, 'Message': text, 'Details': det, 'Sent to': kind === 'access' && to !== admin ? 'organiser' : (to ? 'admin' : ''), 'Status': status });
  // without a sign-in the answer doesn't say whether the trip was found (so it can't be used to check trip keys)
  if (!who.email && kind === 'access' && key && to) return JSON.stringify({ ref: ref, to: 'either' });
  return JSON.stringify({ ref: ref, to: kind === 'access' && trip && trip.organiser && to === trip.organiser ? 'organiser' : 'team' });
}
