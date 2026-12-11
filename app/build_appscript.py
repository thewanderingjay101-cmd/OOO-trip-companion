#!/usr/bin/env python3
"""Build every generated file from app/template.html.

Writes:
  index.html                        the live front end (GitHub Pages), calls the live Apps Script /exec link
  beta/index.html                   the beta front end, calls the Worker API /beta/api (which uses the TEST /exec link in app/beta.json),
                                    with the React app shell (beta/shell/shell.js, built from web/ by `npm run build` there first)
  admin/index.html, beta/admin/index.html  the Claude spend page (app/admin.html) against the live / test backend
  app/appscript/Index.html          the Apps Script page (paste into the editor as "Index")
  app/appscript/project-import.json all four Apps Script files in one JSON (not committed)

Usage: python3 -I app/build_appscript.py          (from anywhere)
       python3 -I app/build_appscript.py --out DIR (write into DIR instead, used by the smoke test)
"""
import json, os, sys

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(here)
out = root
if '--out' in sys.argv:
    out = os.path.abspath(sys.argv[sys.argv.index('--out') + 1])

# The live web app's /exec link: the Pages front end sends its API calls here. Update it if the deployment link changes.
APP_URL = 'https://script.google.com/macros/s/AKfycbwpoGwMWlE_InveJ3rCfw1H_9yewjGpVEWfT-dUrU4Cd0sDZ38SUswcaOFjjyUA1y16/exec'
# The test web app's /exec link (a separate Apps Script project that reads only the test copies). Blank until set up.
BETA_URL = json.load(open(os.path.join(here, 'beta.json'))).get('api', '').strip()
if '--beta-api' in sys.argv:  # smoke test only: build the beta page against a stand-in link
    BETA_URL = sys.argv[sys.argv.index('--beta-api') + 1]
# Since task 60 (10 Dec 2026) the beta pages call the Worker API on their own site, not Apps Script: /beta/api answers
# the calls moved to D1 and passes the rest to the TEST /exec link above (wrangler.jsonc TEST_API, which must match).
# The live pages still call Apps Script directly until the live switch.
BETA_PAGE_API = '/beta/api' if BETA_URL else ''


def write(rel, text):
    p = os.path.join(out, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w') as f:
        f.write(text)


src = os.path.join(here, 'appscript')
tpl = open(os.path.join(here, 'template.html')).read()
index = tpl.replace('/*__DATA__*/', 'null').replace('/*__BOOT__*/', '<?!= boot ?>')
write('app/appscript/Index.html', index)
files = [
    {'name': 'appsscript', 'type': 'json', 'source': open(os.path.join(src, 'appsscript.json')).read()},
] + [
    # every .js file in app/appscript is a server file (Code, Members, Parser, ...)
    {'name': f[:-3], 'type': 'server_js', 'source': open(os.path.join(src, f)).read()}
    for f in sorted(os.listdir(src)) if f.endswith('.js')
] + [
    {'name': 'Index', 'type': 'html', 'source': index},
]
write('app/appscript/project-import.json', json.dumps({'files': files}, ensure_ascii=False))

# The app's home is https://justfollow.app (JY, 26 Nov 2026). The old GitHub Pages address keeps serving the same
# page, and this script (first on the page, before the app reads anything) moves people across:
#  - Old address, in a browser tab: go to the same page on justfollow.app with the same ?query and #tab, and hand the
#    device's saved trips, sign-in and settings over in the #jfmove= fragment (a fragment never reaches any server).
#  - Old address, opened from a Home Screen icon: leaving would open the new address in an in-app browser, so the app
#    keeps working here and a banner offers to move (it opens the new address with ?setup=1, the Home Screen steps).
#  - New address with #jfmove=: copy the handed-over values into this device's storage (never over a value that is
#    already there), then put the original #tab back before the app starts.
# Only keys the app itself uses are carried (trip-*, jf-*, ooo-last), the same ones a link's ks= / st= can already set.
# ?stay=1 on the old address skips the move (a way back if justfollow.app is ever unreachable).
MOVE = '''<script>
(function () {
  var OLD = 'thewanderingjay101-cmd.github.io', NEW = 'https://justfollow.app', OK = /^(trip-.+|jf-[a-z-]+|ooo-last)$/;
  var S = null; try { S = localStorage; } catch (e) {}
  if (location.hostname !== OLD) {
    var m = /^#jfmove=(.*)$/.exec(location.hash || '');
    if (!m) return;
    var d = null; try { d = JSON.parse(decodeURIComponent(m[1])); } catch (e) {}
    if (d && d.v && typeof d.v === 'object' && S) Object.keys(d.v).forEach(function (k) {
      try { if (OK.test(k) && typeof d.v[k] === 'string' && S.getItem(k) == null) S.setItem(k, d.v[k]); } catch (e) {}
    });
    var h = d && typeof d.h === 'string' && /^#[A-Za-z0-9_-]{0,40}$/.test(d.h) ? d.h : '';
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { location.hash = h; }
    return;
  }
  var q = new URLSearchParams(location.search);
  if (q.get('stay') === '1') return;
  function target(extra) {
    var v = {}, n = 0;
    try { for (var i = 0; i < S.length; i++) { var k = S.key(i) || ''; if (OK.test(k)) { v[k] = S.getItem(k); n += k.length + String(v[k]).length; } } } catch (e) {}
    if (n > 60000) delete v['ooo-last'];  // a cached copy of the last trip, fetched again anyway: leave it if the link gets long
    var p = location.pathname.replace(/^\\/OOO-trip-companion/i, '') || '/';
    var sq = new URLSearchParams(location.search); if (extra) sq.set(extra, '1');
    var s = sq.toString();
    return NEW + p + (s ? '?' + s : '') + '#jfmove=' + encodeURIComponent(JSON.stringify({ v: v, h: location.hash || '' }));
  }
  var standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (!standalone) { location.replace(target()); return; }
  window.__jfMoved = true;
  document.addEventListener('DOMContentLoaded', function () {
    var b = document.createElement('div');
    b.id = 'jf-move';
    b.setAttribute('role', 'status');
    b.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom) + 76px);z-index:9998;background:#1B2340;color:#fff;border-radius:14px;padding:12px 14px;font:14px/1.4 Inter,system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25)';
    b.innerHTML = '<b>Just Follow has a new home: justfollow.app</b><br>Open it there and add it to your Home Screen again. Your trips come with you. ' +
      '<a id="jf-move-go" href="#" style="color:#F6B92B;font-weight:700">Open justfollow.app</a>';
    document.body.appendChild(b);
    document.getElementById('jf-move-go').addEventListener('click', function (e) { e.preventDefault(); window.open(target('setup'), '_blank'); });
  });
})();
</script>
'''

# GitHub Pages copy: a full HTML document (Apps Script adds <html>/<head> itself; Pages doesn't)
HEAD = '''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Just Follow">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="theme-color" content="#FCFAF6" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#3A4470" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex">
<link rel="apple-touch-icon" href="just-follow-180.png">
<link rel="icon" type="image/png" href="just-follow-512.png">
<link rel="manifest" href="manifest.webmanifest">
<link rel="preconnect" href="https://script.google.com">
<link rel="preconnect" href="https://script.googleusercontent.com">
''' + MOVE


def manifest(name, icons):
    # Android (Chrome, Samsung Internet) names and draws the Home screen icon from this file; without it Chrome
    # showed the site address as the name. No start_url on purpose: the icon then opens the page it was added
    # from, so the ?ks= / ?trip=&k= keys stay in the link (iPhone needs them; see README "Home Screen").
    return json.dumps({
        'name': name, 'short_name': name, 'display': 'standalone',
        'background_color': '#FCFAF6', 'theme_color': '#FCFAF6',
        'icons': [{'src': icons + 'just-follow-512.png', 'sizes': '512x512', 'type': 'image/png', 'purpose': 'any'},
                  {'src': icons + 'just-follow-180.png', 'sizes': '180x180', 'type': 'image/png', 'purpose': 'any'}],
    }, indent=2) + '\n'


# React app shell (task 71, JY 11 Dec 2026): on the beta page the shell block of the template (header, chat bar, tab bar,
# Night mode, between the JF-SHELL comments) is drawn by web/ (React + TypeScript), built by Vite into beta/shell/shell.js.
# It is a plain blocking script, so the shell is on the page before the old screens' scripts below it run, with the
# same ids and classes. The template's markup stays inside #jf-shell as a fallback until React replaces it. The one-line theme guard keeps Night mode from flashing while shell.js loads. Live and the
# Apps Script page keep the template's own markup until the live switch.
SHELL_START, SHELL_END = '<!--JF-SHELL:', '<!--/JF-SHELL-->'
SHELL_JS = os.path.join(root, 'beta', 'shell', 'shell.js')


def react_shell(page):
    import hashlib
    a, b = page.index(SHELL_START), page.index(SHELL_END) + len(SHELL_END)
    block = page[a:b]
    # the template's markup stays inside #jf-shell as a fallback: React replaces it, and if shell.js ever fails to
    # load the page still has its header, chat bar and tabs (only the Night mode script is left out: theme.ts has it)
    markup = block[:block.rindex('<script>')]
    with open(SHELL_JS, 'rb') as f:
        v = hashlib.sha256(f.read()).hexdigest()[:10]
    guard = ("<script>(function () { try { var t = localStorage.getItem('jf-theme'); if (t !== 'light' && t !== 'dark') return; "
             "document.documentElement.setAttribute('data-theme', t); var m = document.querySelectorAll('meta[name=\"theme-color\"]'); "
             "for (var i = 0; i < m.length; i++) { m[i].setAttribute('data-media', m[i].getAttribute('media') || ''); m[i].removeAttribute('media'); "
             "m[i].setAttribute('content', t === 'dark' ? '#3A4470' : '#FCFAF6'); } } catch (e) {} })();</script>")
    mount = '<div id="jf-shell" style="display:contents">\n' + markup + '</div>\n' + guard + '\n<script src="shell/shell.js?v=' + v + '"></script>'
    return page[:a] + mount + page[b:]


def pages(api, shell=False):
    body = tpl.replace('/*__DATA__*/', 'null').replace('/*__BOOT__*/', json.dumps({'api': api}))
    if shell:
        body = react_shell(body)
    # template.html starts with head content and has no <body>; browsers put the markup in place either way
    return HEAD + body + '\n</html>\n'


live = pages(APP_URL)
write('index.html', live)
write('manifest.webmanifest', manifest('Just Follow', ''))

# Beta page: same app, test backend. It lives on the same origin as the live page, so its device storage
# is kept apart with a "jfbeta:" prefix (otherwise testing would overwrite saved trips and keys of the live app).
BETA_SHIM = '''<script>
(function () {
  var P = 'jfbeta:', S = null;
  try { S = window.localStorage; } catch (e) {}
  function keys() { var a = []; if (!S) return a; for (var i = 0; i < S.length; i++) { var k = S.key(i) || ''; if (k.indexOf(P) === 0) a.push(k.slice(P.length)); } return a; }
  window.__jfls = {
    getItem: function (k) { return S ? S.getItem(P + k) : null; },
    setItem: function (k, v) { if (S) S.setItem(P + k, v); },
    removeItem: function (k) { if (S) S.removeItem(P + k); },
    key: function (i) { var a = keys(); return i < a.length ? a[i] : null; },
    get length() { return keys().length; }
  };
})();
</script>
<!-- the Beta badge sits at the top centre, clear of the Saved button in the top-right corner (JY, 11 Dec 2026) -->
<style>#jf-beta{position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top) + 2px);white-space:nowrap;z-index:9999;background:#B23E1C;color:#fff;font:700 10px/1 Inter,system-ui,sans-serif;letter-spacing:.02em;padding:4px 8px;border-radius:999px;pointer-events:none;opacity:.9}</style>
'''
if BETA_URL:
    beta = pages(BETA_PAGE_API, shell=True)
    beta = beta.replace('localStorage', '__jfls')  # every storage call goes through the prefixed shim below
    beta = beta.replace('<meta name="apple-mobile-web-app-title" content="Just Follow">',
                        '<meta name="apple-mobile-web-app-title" content="JF Beta">')
    beta = beta.replace('href="just-follow-180.png"', 'href="../just-follow-180.png"')
    beta = beta.replace('href="just-follow-512.png"', 'href="../just-follow-512.png"')
    beta = beta.replace('<title>Just Follow</title>', '<title>Just Follow Beta</title>', 1)
    beta = beta.replace('<link rel="preconnect" href="https://script.google.com">', BETA_SHIM + '<link rel="preconnect" href="https://script.google.com">', 1)
    beta = beta.replace('\n</html>\n', '\n<div id="jf-beta">Beta version</div>\n</html>\n')
    write('beta/manifest.webmanifest', manifest('JF Beta', '../'))
else:
    beta = '''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Just Follow Beta</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#FCFAF6;color:#1B2340;display:grid;place-items:center;min-height:100vh;padding:16px;box-sizing:border-box;text-align:center}</style>
</head><body><p>The Just Follow beta isn't connected to its test backend yet.</p></body></html>
'''
write('beta/index.html', beta)

# Claude spend page (task 40): admin/ calls the live backend, beta/admin/ the test one. It reads the sign-in the app
# saved on this browser (the beta app keeps its own under the "jfbeta:" prefix), and the server checks the email.
adm = open(os.path.join(here, 'admin.html')).read()
def admin(api, skey, home):
    return (adm.replace("/*__API__*/''", json.dumps(api)).replace("/*__SKEY__*/'jf-session'", json.dumps(skey))
            .replace("/*__APP__*/'/'", json.dumps(home)))
write('admin/index.html', admin(APP_URL, 'jf-session', '/'))
write('beta/admin/index.html', admin(BETA_PAGE_API, 'jfbeta:jf-session', '/beta/'))
print('ok', [(f['name'], len(f['source'])) for f in files], ('index.html', len(live)),
      ('beta/index.html', len(beta), 'test backend' if BETA_URL else 'placeholder'))
