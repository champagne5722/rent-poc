// #658 的回歸測試。
// S2-02 把「只補記答案」的【定案】留言當成決定變更。
// 所以 D-14、D-15 被判成過期。
// 規則從嚴：補記留言只能有四樣內容。
// 四樣是標題行、答案行、固定句、「依據」底下的段落。
// 其他任何內容都當成決定變更。
// 案例來源是 #691、#707 的真實補記留言。
// 見 #658 留言 7458601895 第 5 項。
// 接縫是 defaultFreshDeps 的 ticketTime。
// ticketTime 真的讀留言，並挑出定案留言。
// 它的結果再交給 judgeFreshness。
// GitHub 與 git 注入假的結果。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAnswerOnlyComment } from './atlas-checks.mjs';
import { createAtlasFreshCheck, defaultFreshDeps, judgeFreshness } from './atlas-fresh-checks.mjs';

const toMs = (iso) => Date.parse(iso);
// 合格的補記留言：只有四樣內容，固定句寫在清單項目裡。
const ANSWER_ONLY = [
  '【定案】D-14 放進設計圖冊（補記使用者的答案）',
  '',
  '圖的答案：畫，放圖冊。使用者原話：「確認定案」。',
  '',
  '- 這則留言只補記，不改任何決定。',
  '',
  '## 依據',
  '',
  '- `docs/design-atlas/README.md` 更新紀錄 2026-12-06 新增 D-14 那一筆。',
].join('\n');
// #691 的真實留言：清單裡多兩項說明，是其他內容，必須當成決定變更。
const REAL_691 = [
  '【定案】D-14 放進設計圖冊（補記使用者的答案）',
  '',
  '圖的答案：畫，放圖冊。使用者原話：「因為我也還在學 matt 的 skill，幫我整理成圖，放到圖冊中」與「確認定案」。',
  '',
  '- 這兩句原話在 2026-12-06 說的，原本只記在 `docs/design-atlas/README.md` 的更新紀錄。',
  '- 2026-12-06 圖冊的檢查（#666 的 S1-10）上線後，圖冊的每一列必須在依據的票上有這一行。使用者在 #658 的實作對話同意把原話補記到這張票，原話是「可以」。',
  '- 這則留言只補記，不改任何決定。',
  '',
  '## 依據',
  '',
  '- `docs/design-atlas/README.md` 更新紀錄 2026-12-06 新增 D-14 那一筆。',
  '- #666 的 S1-10 與 `docs/agents/workflow.md`「畫圖的流程」寫的答案行格式。',
].join('\n');
// #707 的真實留言：和 #691 同一個結構。
const REAL_707 = [
  '【定案】D-15 放進設計圖冊（補記使用者的答案）',
  '',
  '圖的答案：畫，放圖冊。使用者原話：「確認放進圖冊」。',
  '',
  '- 這句原話在 2026-12-06 說的，原本只記在 `docs/design-atlas/README.md` 的更新紀錄。',
  '- 2026-12-06 圖冊的檢查（#666 的 S1-10）上線後，圖冊的每一列必須在依據的票上有這一行。使用者在 #658 的實作對話同意把原話補記到這張票，原話是「可以」。',
  '- 這則留言只補記，不改任何決定。',
  '',
  '## 依據',
  '',
  '- `docs/design-atlas/README.md` 更新紀錄 2026-12-06 新增 D-15 那一筆。',
  '- #666 的 S1-10 與 `docs/agents/workflow.md`「畫圖的流程」寫的答案行格式。',
].join('\n');
const CHANGED = ['【定案】改成每次先問再畫', '', '圖的答案：畫，放圖冊。使用者原話：「確認定案」。', '', '- 第 2 點改了。'].join('\n');
// 沒有固定句，只有答案行：是決定變更
const ANSWER_LINE_ONLY = ['【定案】補記', '', '圖的答案：畫，放圖冊。使用者原話：「好」。'].join('\n');

const ROW = '| D-14 | 工作流程 | 標題 | 問題 | 定案 | `docs/x/D-14` | #691 |';
const readmeWith = (log = []) => ['## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ROW, '', '## 更新紀錄', '', ...log, ''].join('\n');
const README = readmeWith();
const diagramTime = async () => toMs('2026-12-06T10:00:00Z');

const problemsFor = async (comments, { readme = README, page = '<span>D-14</span>（1 張）' } = {}) => {
  const deps = defaultFreshDeps({ fetchComments: async () => comments });
  const callDep = (name) => (...args) => deps[name]({ cwd: '/repo' }, ...args);
  return judgeFreshness({ readme, page, deps: { diagramTime, ticketTime: callDep('ticketTime'), adrTime: async () => null } });
};
const comment = (body, createdAt) => ({ body, createdAt });
const stale = (p) => p.filter((x) => x.reason === 'stale-no-exemption');

test('S2-02：只補記答案、沒有改決定的【定案】留言，不讓圖被判成過期', async () => {
  const p = await problemsFor([comment(CHANGED, '2026-12-05T10:00:00Z'), comment(ANSWER_ONLY, '2026-12-07T10:00:00Z')]);
  assert.deepEqual(stale(p), []);
});

test('S2-02：改了決定的【定案】留言，圖仍然過期', async () => {
  const p = await problemsFor([comment(ANSWER_ONLY, '2026-12-05T10:00:00Z'), comment(CHANGED, '2026-12-07T10:00:00Z')]);
  assert.equal(stale(p).length, 1);
});

test('S2-02：沒有照固定寫法（缺「只補記，不改任何決定」那一句）的【定案】留言，仍算決定變更', async () => {
  const p = await problemsFor([comment(ANSWER_LINE_ONLY, '2026-12-07T10:00:00Z')]);
  assert.equal(stale(p).length, 1);
});

test('S2-02：#691 的真實補記留言多兩項說明，當成決定變更，圖被判成過期', async () => {
  assert.equal(isAnswerOnlyComment(comment(REAL_691)), false);
  const p = await problemsFor([comment(REAL_691, '2026-12-06T13:42:49Z')]);
  assert.equal(stale(p).length, 1);
});

test('S2-02：補記留言多任何一樣內容都當成決定變更，少一樣也是', () => {
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY)), true);
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY.replace('## 依據', '## 其他'))), false);
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY.replace('\n\n## 依據', '\n\n補一句說明。\n\n## 依據'))), false);
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY + '\n\n## 其他\n\n- 另一段。')), false);
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY.replace('- 這則留言只補記，不改任何決定。', ''))), false);
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY.replace('圖的答案：畫，放圖冊。使用者原話：「確認定案」。', ''))), false);
  // 沒有「依據」段落也合格
  assert.equal(isAnswerOnlyComment(comment(ANSWER_ONLY.split('\n\n## 依據')[0])), true);
});

test('S2-02：#691、#707 的真實留言，D-14、D-15 的判斷仍放行，原因是那兩筆「這次不需要換」', async () => {
  const reason = '那則定案留言只補記使用者放圖冊的答案與原話，沒有改決定。';
  for (const [id, n, body] of [['D-14', 691, REAL_691], ['D-15', 707, REAL_707]]) {
    const log = [`- 2026-12-06：${id} 依據 #${n}，這次不需要換：${reason}`];
    const row = ROW.replaceAll('D-14', id).replace('#691', `#${n}`);
    const readme = readmeWith(log).replace(ROW, row);
    const page = `<span>${id}</span>（1 張）${reason}`;
    const comments = [comment(body, '2026-12-06T13:42:49Z')];
    assert.deepEqual(await problemsFor(comments, { readme, page }), [], id);
    // 對照：拿掉那一筆豁免，同樣的留言會讓圖過期。放行是靠那一筆，不是靠略過留言。
    const without = await problemsFor(comments, { readme: readmeWith().replace(ROW, row), page });
    assert.equal(stale(without).length, 1, id);
  }
});

test('S2-02：因為略過補記留言才放行時，判斷紀錄的原因是 answer-only-skipped', async () => {
  const run = async (comments) => {
    const fetched = defaultFreshDeps({ fetchComments: async () => comments });
    const deps = { ...fetched, readReadme: () => README, readPage: () => '<span>D-14</span>（1 張）', diagramTime, adrTime: async () => null, folderTime: () => null };
    return createAtlasFreshCheck({ deps }).s202.evaluate({ hook_event_name: 'Stop', cwd: '/repo' }, { records: () => [] });
  };
  assert.deepEqual(await run([comment(CHANGED, '2026-12-05T10:00:00Z'), comment(ANSWER_ONLY, '2026-12-07T10:00:00Z')]), { violation: false, reason: 'answer-only-skipped' });
  // 略過沒有改變結果時，維持原來的原因代號。
  assert.deepEqual(await run([comment(CHANGED, '2026-12-05T10:00:00Z')]), { violation: false, reason: 'atlas-fresh' });
});
