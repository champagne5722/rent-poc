// #373：建 issue 的負責 skill 來自對照表的 issueCreateOwners（to-spec、to-tickets、wayfinder）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideArtifacts, issueCreateOwners } from './artifact-gate-lib.mjs';
import { loadMap } from './lib.mjs';

const ev = { tool_name: 'Bash', cwd: '/tmp', tool_input: { command: 'gh issue create -R champagne5722/rent-poc --title x --body y' } };
const map = (extra) => ({ ...loadMap(), enforce: true, ...extra });
const decide = (m, loaded) =>
  decideArtifacts(ev, m, { role: 'controller', hasLoaded: (s) => loaded.includes(s), loadUnreadable: () => false, readFile: () => null })[0];

test('對照表的清單是 to-spec、to-tickets、wayfinder', () => {
  assert.deepEqual(issueCreateOwners(loadMap()), ['to-spec', 'to-tickets', 'wayfinder']);
});

for (const skill of ['to-spec', 'to-tickets', 'wayfinder']) {
  test(`載入 ${skill} 後建 issue：enforce=true 放行（真實案例：載入 to-spec 後建規格 issue）`, () => {
    const r = decide(map(), [skill]);
    assert.equal(r.action, 'allow');
    assert.equal(r.skill, skill);
  });
}

for (const skill of ['grilling', 'domain-modeling', 'implement']) {
  test(`只載入 ${skill}：建 issue 照設計擋下，訊息列出三個負責 skill`, () => {
    const r = decide(map(), [skill]);
    assert.equal(r.action, 'block');
    for (const n of ['to-spec', 'to-tickets', 'wayfinder']) assert.ok(r.message.includes(n), n);
  });
}

test('沒有載入任何 skill：擋下；enforce=false 只記錄', () => {
  assert.equal(decide(map(), []).action, 'block');
  assert.equal(decide(map({ enforce: false }), []).action, 'warn');
});

test('對照表沒有 issueCreateOwners：退回只認 to-tickets', () => {
  const m = map({ issueCreateOwners: undefined });
  assert.equal(decide(m, ['to-tickets']).action, 'allow');
  assert.equal(decide(m, ['to-spec']).action, 'block');
});
