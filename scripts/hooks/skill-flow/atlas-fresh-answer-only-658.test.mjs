// #658 的回歸測試。
// S2-02 把「只補記答案」的【定案】留言當成決定變更。
// 所以 D-14、D-15 被判成過期。
// 案例來源是 #691、#707 的真實補記留言。
// 見 #658 留言 7458601895 第 5 項。
// 接縫是 defaultFreshDeps 的 ticketTime。
// ticketTime 真的讀留言，並挑出定案留言。
// 它的結果再交給 judgeFreshness。
// GitHub 與 git 注入假的結果。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultFreshDeps, judgeFreshness } from './atlas-fresh-checks.mjs';

const toMs = (iso) => Date.parse(iso);
// 與 #691 的真實留言同一個寫法
const ANSWER_ONLY = [
  '【定案】D-14 放進設計圖冊（補記使用者的答案）',
  '',
  '圖的答案：畫，放圖冊。使用者原話：「確認定案」。',
  '',
  '- 這則留言只補記，不改任何決定。',
].join('\n');
const CHANGED = ['【定案】改成每次先問再畫', '', '圖的答案：畫，放圖冊。使用者原話：「確認定案」。', '', '- 第 2 點改了。'].join('\n');
// 沒有固定句，只有答案行：是決定變更
const ANSWER_LINE_ONLY = ['【定案】補記', '', '圖的答案：畫，放圖冊。使用者原話：「好」。'].join('\n');

const ROW = '| D-14 | 工作流程 | 標題 | 問題 | 定案 | `docs/x/D-14` | #691 |';
const README = ['## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ROW, '', '## 更新紀錄', ''].join('\n');

const problemsFor = async (comments) => {
  const deps = defaultFreshDeps({ fetchComments: async () => comments });
  const callDep = (name) => (...args) => deps[name]({ cwd: '/repo' }, ...args);
  const diagramTime = async () => toMs('2026-12-06T10:00:00Z');
  return judgeFreshness({ readme: README, page: '<span>D-14</span>（1 張）', deps: { diagramTime, ticketTime: callDep('ticketTime'), adrTime: async () => null } });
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
