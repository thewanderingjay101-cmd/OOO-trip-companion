#!/usr/bin/env python3
"""Test plan check (JY, 10 Dec 2026): a pull request can only merge once its body has a "## Test plan" section
with at least one checkbox and every box ticked. Each box is one test case, tagged with how it is covered:
  [unit]     a Node or Python test in tests/ that runs in CI
  [beta-qa]  a check in tests/beta_qa.mjs that runs on the PR's preview
  [manual]   walked by hand on the preview, with a screenshot posted on the PR or in the thread (rare: say why)
  [none]     nothing to test (docs, comments or workflow wording only): say why
See README "Test plans and the merge gate".

  python3 -I tests/test_plan_check.py --selftest     checks this script (runs in CI with the other tests)
  PR_BODY="..." python3 -I tests/test_plan_check.py   checks a PR body (the test-plan workflow does this)
The body comes from an environment variable, never from the command line or the shell, because anyone can
write a PR body on a public repo."""
import os, re, sys

TAGS = ('unit', 'beta-qa', 'manual', 'none')


def check(body):
    """Returns a list of problems; empty means the test plan is complete."""
    body = (body or '').replace('\r\n', '\n')
    # the section runs from "## Test plan" to the next heading of level 1 or 2 (or the end)
    m = re.search(r'^#{2,3}\s*Test plan\b[^\n]*\n(.*?)(?=^#{1,2}\s|\Z)', body, re.M | re.S | re.I)
    if not m:
        return ['The PR body has no "## Test plan" section. Copy it from .github/pull_request_template.md.']
    section = re.sub(r'<!--.*?-->', '', m.group(1), flags=re.S)  # template hints are comments, never cases
    boxes = re.findall(r'^\s*[-*]\s+\[([ xX])\]\s*(.*)$', section, re.M)
    if not boxes:
        return ['The Test plan has no test cases. Add one "- [ ] [tag] case" line per case.']
    problems = []
    for ticked, text in boxes:
        text = text.strip()
        tag = re.match(r'\[([a-z-]+)\]', text)
        if not tag or tag.group(1) not in TAGS:
            problems.append('Case has no [unit], [beta-qa], [manual] or [none] tag: ' + text[:120])
        elif len(text) - tag.end() < 8:
            problems.append('Case says too little about what is tested: ' + text[:120])
        if ticked == ' ':
            problems.append('Not done yet: ' + text[:120])
    return problems


def selftest():
    good = '## Summary\nx\n\n## Test plan\n<!-- - [ ] [unit] hint -->\n- [x] [unit] splitParts adds up to the total\n- [X] [beta-qa] Only mine shows only my rows\n\n## Notes\n- [ ] not part of the plan\n'
    cases = [
        (good, 0),
        ('## Summary\nno plan', 1),
        ('## Test plan\nnothing here\n', 1),
        ('## Test plan\n- [ ] [unit] splitParts adds up to the total\n', 1),
        ('## Test plan\n- [x] splitParts adds up to the total\n', 1),
        ('## Test plan\n- [x] [beta-qa] ok\n', 1),
        ('## Test plan\r\n- [x] [none] README wording only, no code\r\n', 0),
        ('### Test plan\n* [x] [manual] Face ID prompt on a real iPhone (Playwright has no Face ID), screenshot on PR\n', 0),
        ('## Test plan\n- [x] [unit] one case that is ticked\n- [ ] [beta-qa] one case that is not ticked\n', 1),
        ('## Test plan\n<!-- - [x] [unit] only a hint inside a comment -->\n', 1),
    ]
    fails = 0
    for body, want in cases:
        got = len(check(body))
        ok = (got == 0) == (want == 0)
        print(('ok   ' if ok else 'FAIL ') + repr(body[:60]) + ' -> %d problem(s)' % got)
        fails += not ok
    print('%d of %d passed' % (len(cases) - fails, len(cases)))
    return 1 if fails else 0


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    problems = check(os.environ.get('PR_BODY', ''))
    out = os.environ.get('GITHUB_STEP_SUMMARY')
    lines = ['Test plan complete.'] if not problems else ['Test plan not done:'] + ['- ' + p for p in problems]
    print('\n'.join(lines))
    if out:
        with open(out, 'a') as f:
            f.write('\n'.join(lines) + '\n')
    sys.exit(1 if problems else 0)
