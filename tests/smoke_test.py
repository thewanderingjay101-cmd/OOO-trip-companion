#!/usr/bin/env python3
"""Smoke test: the committed generated files match a fresh build, the scripts parse, and the
beta page keeps its device storage apart from the live page. Run: python3 -I tests/smoke_test.py
Needs Python 3 and Node (for `node --check`). Reads no trip data and calls no backend."""
import json, os, re, subprocess, sys, tempfile

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
build = os.path.join(root, 'app', 'build_appscript.py')
fails = []


def check(ok, msg):
    print(('ok   ' if ok else 'FAIL ') + msg)
    if not ok:
        fails.append(msg)


def read(*p):
    with open(os.path.join(*p)) as f:
        return f.read()


def node_check(code, label):
    with tempfile.NamedTemporaryFile('w', suffix='.js', delete=False) as f:
        f.write(code)
    r = subprocess.run(['node', '--check', f.name], capture_output=True, text=True)
    os.unlink(f.name)
    check(r.returncode == 0, label + ('' if r.returncode == 0 else ': ' + r.stderr.strip()[:300]))


with tempfile.TemporaryDirectory() as tmp:
    subprocess.run([sys.executable, '-I', build, '--out', tmp], check=True, capture_output=True)
    for rel in ['index.html', 'app/appscript/Index.html', 'beta/index.html', 'manifest.webmanifest', 'beta/manifest.webmanifest', 'admin/index.html', 'beta/admin/index.html']:
        check(read(tmp, rel) == read(root, rel), rel + ' is up to date with the template (run app/build_appscript.py)')

    live = read(root, 'index.html')
    check('"api": "https://script.google.com/macros/s/' in live, 'index.html calls the live /exec link')
    check('/*__BOOT__*/' not in live and '/*__DATA__*/' not in live, 'index.html has no unfilled placeholders')
    scripts = re.findall(r'<script(?![^>]*type="application/json")[^>]*>(.*?)</script>', live, re.S)
    check(len(scripts) >= 2, 'index.html has its scripts (%d)' % len(scripts))
    for i, s in enumerate(scripts):
        node_check(s, 'index.html script %d parses' % (i + 1))

    # moved to justfollow.app: the move script runs first on the Pages copies, and never on the Apps Script page
    mv = live.find("NEW = 'https://justfollow.app'")
    check(mv != -1 and mv < live.find('window.__setTheme'), 'index.html moves old-address visitors to justfollow.app before the app starts')
    check('jfmove' not in read(root, 'app', 'appscript', 'Index.html'), 'the Apps Script page has no move script')
    check("location.hostname === 'thewanderingjay101-cmd.github.io'" in read(root, 'policies', 'index.html'), 'policies page forwards from the old address')
    check('"pattern": "justfollow.app", "custom_domain": true' in read(root, 'wrangler.jsonc'), 'wrangler.jsonc keeps the justfollow.app Custom Domain')
    # the Worker API (task 60) passes unmoved calls to the same /exec links the build uses
    wr = json.loads(re.sub(r'^\s*//.*$', '', read(root, 'wrangler.jsonc'), flags=re.M))
    bj = json.loads(read(root, 'app', 'beta.json')).get('api', '').strip()
    check(wr['vars']['TEST_API'] == bj, 'wrangler.jsonc TEST_API matches app/beta.json')
    check('"api": "' + wr['vars']['LIVE_API'] + '"' in live, 'wrangler.jsonc LIVE_API matches the live page\'s /exec link')
    check(not bj or '"api": "/beta/api"' in read(root, 'beta', 'index.html'), 'beta/index.html calls /beta/api')
    # every test command in the README's "Build and test" list runs in CI too, and every test file is in that list
    readme, ci = read(root, 'README.md'), read(root, '.github', 'workflows', 'backend.yml')
    block = readme.split('## Build and test', 1)[1].split('```', 2)[1]
    cmds = [l.split('#')[0].strip() for l in block.splitlines() if l.strip().startswith(('python3 -I tests/', 'node tests/'))]
    check(cmds and all(c in ci for c in cmds), 'every test in the README\'s Build and test list runs in CI')
    tests = sorted(f for f in os.listdir(os.path.join(root, 'tests')) if f.endswith(('_test.py', '_test.js', '_test.mjs')))
    check(all(any(c.endswith('tests/' + f) for c in cmds) for f in tests), 'every tests/*_test file is in the README\'s Build and test list')

    # Ops portal (task 67): beta/ops/ is portal/ built by Vite (CI's Portal workflow rebuilds it and compares)
    # One build, two copies (11 Dec 2026): ops/ (live) is the same files as beta/ops/ (test), with relative asset links;
    # the page picks /api or /beta/api, and its sign-in, from its own path.
    ops = read(root, 'beta', 'ops', 'index.html')
    check('noindex' in ops and 'src="./assets/' in ops, 'the Ops portal uses relative asset links and is kept out of search engines')
    def tree(*parts):
        base = os.path.join(root, *parts)
        return {os.path.relpath(os.path.join(d, f), base): open(os.path.join(d, f), 'rb').read() for d, _, fs in os.walk(base) for f in fs}
    check(os.path.isdir(os.path.join(root, 'ops')) and tree('ops') == tree('beta', 'ops'), 'ops/ (live) is an exact copy of beta/ops/ (test)')
    bundle = ''.join(read(root, 'beta', 'ops', 'assets', f) for f in os.listdir(os.path.join(root, 'beta', 'ops', 'assets')) if f.endswith('.js'))
    check('/beta/api' in bundle and 'jfbeta:jf-session' in bundle and re.search(r'[`"\']/api[`"\']', bundle) and re.search(r'[`"\']jf-session[`"\']', bundle),
          'the Ops portal knows both stages: /beta/api with the beta sign-in, /api with the live one')
    check('installSample' not in bundle and 'mei.t@example.com' not in bundle, 'the Ops portal build has no sample rows')

    # Claude spend page (task 40): live calls the live backend with the live sign-in, beta/admin/ the test one with its own
    adm, badm = read(root, 'admin', 'index.html'), read(root, 'beta', 'admin', 'index.html')
    check('var API = "https://script.google.com/macros/s/' in adm and 'var SKEY = "jf-session"' in adm, 'admin page calls the live /exec link with the live sign-in')
    check('var SKEY = "jfbeta:jf-session"' in badm and 'var APP = "/beta/"' in badm, 'beta admin page uses the beta sign-in')
    check('/*__' not in adm and '/*__' not in badm, 'admin pages have no unfilled placeholders')
    check('noindex' in adm, 'admin page is kept out of search engines')
    for i, s in enumerate(re.findall(r'<script[^>]*>(.*?)</script>', adm, re.S)):
        node_check(s, 'admin page script %d parses' % (i + 1))
    for f in sorted(x for x in os.listdir(os.path.join(root, 'app', 'appscript')) if x.endswith('.js')):
        src = read(root, 'app', 'appscript', f)
        node_check(src, f + ' parses')
    code = read(root, 'app', 'appscript', 'Code.js')
    check(re.search(r"TRIPS_SHEET_ID = '';", code) is not None, 'Code.js keeps the Trips sheet id out of the public repo')
    meta = re.search(r"data\.meta = \{[^}]*\}", code)
    check(meta is not None and 'trip.doc' not in meta.group(0) and 'trip.sheet' not in meta.group(0), 'the page never gets the doc or sheet ids (data.meta)')
    for fn in ['openTrip', 'refreshTrip', 'getInbox', 'postInbox', 'doGet', 'doPost']:
        check(re.search(r'\nfunction ' + fn + r'\(', code) is not None, 'Code.js defines ' + fn)

    # beta page built against a stand-in link: storage must go through the prefixed shim
    beta_dir = os.path.join(tmp, 'b')
    subprocess.run([sys.executable, '-I', build, '--out', beta_dir, '--beta-api', 'https://example.invalid/exec'],
                   check=True, capture_output=True)
    beta = read(beta_dir, 'beta/index.html')
    shim_end = beta.index('</script>')
    check('"api": "/beta/api"' in beta, 'beta page calls the Worker API /beta/api (task 60), not Apps Script directly')
    check('localStorage' not in beta[shim_end:], 'beta page never touches the live page\'s storage directly')
    check("var P = 'jfbeta:'" in beta, 'beta page prefixes its storage keys')
    check('S = __jfls' in beta and beta.index('S = __jfls') > shim_end, 'beta move script hands over only the beta storage')
    check('id="jf-beta">Beta version<' in beta and '../just-follow-180.png' in beta, 'beta page is labelled and finds the icons')
    badge = re.search(r'#jf-beta\{([^}]*)\}', beta)
    check(badge is not None and 'left:50%' in badge.group(1) and 'right:' not in badge.group(1),
          'the Beta badge is centred at the top, not in the corner where the Saved button sits')
    for i, s in enumerate(re.findall(r'<script(?![^>]*type="application/json")[^>]*>(.*?)</script>', beta, re.S)):
        node_check(s, 'beta page script %d parses' % (i + 1))

    # React app shell (task 71): beta draws the shell from beta/shell/shell.js (built from web/), live keeps the template's
    import hashlib
    sj = os.path.join(root, 'beta', 'shell', 'shell.js')
    check(os.path.exists(sj), 'beta/shell/shell.js is built (npm run build in web/)')
    if os.path.exists(sj):
        v = hashlib.sha256(open(sj, 'rb').read()).hexdigest()[:10]
        sjs = read(root, 'beta', 'shell', 'shell.js')
        check('<script src="shell/shell.js?v=' + v + '"></script>' in beta, 'beta page loads the current shell.js (its hash in the link)')
        check('__jfls' in sjs and 'jf-theme' in sjs and '__setTheme' in sjs, 'the shell keeps Night mode under the beta storage prefix')
        check('import.meta' not in sjs and not re.search(r'^\s*(import|export)\s', sjs, re.M), 'shell.js is a plain script (no modules), so it runs before the page scripts after it')
    mount = beta.find('<div id="jf-shell"')
    check(mount != -1 and mount < beta.find('<script src="shell/shell.js') < beta.find('function startApp('), 'beta mounts the shell before the old screens\' scripts run')
    fb = beta[mount:beta.find('<script src="shell/shell.js')]
    check(beta.count('<header class="top">') == 1 and '<header class="top">' in fb and '<nav class="tabbar"' in fb,
          'beta keeps the template shell only inside #jf-shell, as the fallback React replaces')
    check('window.__setTheme = function' not in beta and "var t = localStorage" not in beta, 'beta has no old Night mode script and no global from the theme guard')
    check('<header class="top">' in live and '<nav class="tabbar"' in live and 'id="jf-shell"' not in live,
          'live keeps the template shell until the live switch')
    check('id="jf-shell"' not in read(root, 'app', 'appscript', 'Index.html'), 'the Apps Script page keeps the template shell')

print('\n%d failed' % len(fails) if fails else '\nall passed')
sys.exit(1 if fails else 0)
