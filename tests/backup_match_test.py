"""Checks that a Back-up Food List entry with "(backup to X)" lands on the stop named X, in both parsers
(app/build_data.py and app/appscript/Parser.js). Made-up places only. Run: python3 tests/backup_match_test.py"""
import json, os, subprocess, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
sys.path.insert(0, os.path.join(ROOT, 'app'))
import build_data  # noqa: E402

FOR_LINES = ['18 Jan coffee (backup to Cafe Mot)', '18 Jan coffee (backup to Cà Phê Hai)', '18 Jan coffee', '18 Jan dinner']
EXPECT = ['Cafe Mot', 'Cà Phê Hai', 'Cafe Mot', None]


def days():
    item = lambda n, meal: {'kind': 'Meal', 'meal': meal, 'name': n, 'backups': []}
    return [{'label': '18 Jan', 'items': [item('Cafe Mot', 'Coffee'), item('Cà Phê Hai', 'Coffee')]}]


def where(ds):
    out = []
    for i in range(len(FOR_LINES)):
        hit = [it['name'] for it in ds[0]['items'] if any(b['name'] == 'B%d' % i for b in it['backups'])]
        out.append(hit[0] if hit else None)
    return out


def py():
    ds = days()
    build_data.attach_backups(ds, [{'name': 'B%d' % i, 'info': [], 'links': [], 'for': build_data.for_tags(f)} for i, f in enumerate(FOR_LINES)])
    return where(ds)


def js():
    src = open(os.path.join(ROOT, 'app', 'appscript', 'Parser.js'), encoding='utf-8').read()
    script = src + '\nvar ds = ' + json.dumps(days()) + ';\nkv_attachBackups(ds, ' + json.dumps(FOR_LINES) + '.map(function (f, i) {' \
        ' return {name: "B" + i, info: [], links: [], "for": kv_forTags(f)}; }));\nconsole.log(JSON.stringify(ds));'
    ds = json.loads(subprocess.run(['node', '-e', script], capture_output=True, text=True, check=True).stdout)
    return where(ds)


fails = 0
for name, got in (('build_data.py', py()), ('Parser.js', js())):
    ok = got == EXPECT
    fails += not ok
    print(('ok   ' if ok else 'FAIL ') + name + ' backups land on ' + json.dumps(got, ensure_ascii=False))
sys.exit(1 if fails else 0)
