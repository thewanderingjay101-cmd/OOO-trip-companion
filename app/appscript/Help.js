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
      sendEmail_({ to: to, kind: 'help', trip: trip ? trip.key : '', replyTo: reply,
        subject: (kind === 'access' ? 'Can\'t get in' : 'Help request') + (trip ? ' · ' + trip.name : '') + ' · ' + ref,
        text: (kind === 'access' ? 'Someone needs help getting into ' + (trip ? trip.name : 'a trip') + '.' : 'A Just Follow help request.') +
          '\n\n"' + text + '"\n\nFrom: ' + (who.name ? who.name + ' ' : '') + (reply || 'no email given') + (who.email ? ' (signed in)' : ' (not signed in)') +
          '\nReference: ' + ref + '\n\nDetails: ' + det + (reply ? '\n\nPress Reply to answer them at ' + reply + '.' : '') });
    } catch (err) { status = 'Email not sent (' + err.message + ')'; }
  } else if (status === 'New') status = 'No ' + (kind === 'access' ? 'organiser or ' : '') + 'ADMIN_EMAIL set';
  membersAppend_('Support', { 'Time': nowText_(), 'Ref': ref, 'Kind': kind, 'Trip': trip ? trip.key : String(key || '').slice(0, 64),
    'Name': who.name, 'Email': reply, 'Message': text, 'Details': det, 'Sent to': kind === 'access' && to !== admin ? 'organiser' : (to ? 'admin' : ''), 'Status': status });
  return JSON.stringify({ ref: ref, to: kind === 'access' && trip && trip.organiser && to === trip.organiser ? 'organiser' : 'team' });
}
