// #371 的測試：對照表的判準欄位，與比對樣式的校準。
// 誤中的句子取自 2026-12-02 的真實派工指令（去掉票號以外的個資）。
// 題目與答案不放在 repo。這裡只測對照表本身。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const map = loadMap();
const byName = new Map(map.skills.map((e) => [e.name, e]));
const criteria = (name) => (byName.get(name)?.criteria ?? []).join('\n');

/** 派工指令會觸發哪些 skill（與 lib.mjs 的 entryTriggered 相同的判斷）。 */
const hits = (prompt) => map.skills.filter((e) => e.triggers.some((t) => new RegExp(t, 'i').test(prompt))).map((e) => e.name);

test('判準欄位是非空字串陣列，且句子用「必須」，不用「不得」', () => {
  const withCriteria = map.skills.filter((e) => e.criteria !== undefined);
  assert.ok(withCriteria.length >= 7, '至少七個 skill 有判準');
  for (const e of withCriteria) {
    assert.ok(Array.isArray(e.criteria) && e.criteria.length > 0, `${e.name} 的判準必須是非空陣列`);
    for (const c of e.criteria) {
      assert.equal(typeof c, 'string');
      assert.ok(c.length >= 10, `${e.name} 的判準太短：${c}`);
      assert.ok(!c.includes('不得'), `${e.name} 的判準含「不得」：${c}`);
      assert.ok(!/\p{Extended_Pictographic}/u.test(c), `${e.name} 的判準含 emoji`);
    }
  }
});

test('判準：使用者已給決定但還沒定案時，用 grill-with-docs，不用 to-spec', () => {
  const c = `${criteria('grill-with-docs')}\n${criteria('to-spec')}`;
  assert.match(criteria('grill-with-docs'), /已給出決定|已給決定/);
  assert.match(criteria('grill-with-docs'), /還沒定案/);
  assert.match(c, /不用 `?to-spec`?|不是 `?to-spec`?|不選 `?to-spec`?/);
  assert.match(criteria('to-spec'), /已定案/);
  assert.match(criteria('to-spec'), /grill-with-docs/);
});

test('判準：定案涉及領域用詞、GLOSSARY.md 或 ADR 用 grill-with-docs，其餘用 grilling', () => {
  assert.match(criteria('grill-with-docs'), /領域用詞/);
  assert.match(criteria('grill-with-docs'), /GLOSSARY\.md/);
  assert.match(criteria('grill-with-docs'), /ADR/);
  assert.match(criteria('grilling'), /其餘/);
  assert.match(criteria('grilling'), /grill-with-docs/);
});

test('判準：成品或解釋內容用到圖，必須選 diagram-design；要外行人看得懂時 eli5 與 diagram-design 都選', () => {
  assert.match(criteria('diagram-design'), /必須選 `?diagram-design`?/);
  assert.match(criteria('diagram-design'), /外行人/);
  assert.match(criteria('diagram-design'), /eli5/);
  assert.match(criteria('eli5'), /外行人/);
  assert.match(criteria('eli5'), /diagram-design/);
  assert.match(criteria('eli5'), /都選|同時選/);
});

test('判準：立完地圖之後，下一步是 to-spec，不是 to-tickets', () => {
  assert.match(criteria('wayfinder'), /立完地圖/);
  assert.match(criteria('wayfinder'), /下一步是 `?to-spec`?/);
  assert.match(criteria('wayfinder'), /不是 `?to-tickets`?/);
  assert.match(criteria('to-tickets'), /to-spec/);
});

test('題目與答案沒有進 repo：skill-flow 資料夾沒有題目檔與選擇紀錄', () => {
  for (const name of fs.readdirSync(here)) {
    assert.ok(!/^(questions|requests-only|choices[\w-]*)\.json$/.test(name), `不該有 ${name}`);
  }
});

// 每個誤中的樣式：一個原本誤中的真實句子（必須不再觸發），加一個該觸發的句子（仍必須觸發）。

test('開 PR：實作派工裡「用 pr skill 對 dev 開好 PR」是步驟，不是 pr 的派工', () => {
  const real = '實作完成後 push 分支，並用 `pr` skill 對 `dev` 開好 PR，PR 本文寫 `Closes #302`。等 CI 跑完並回報結果。';
  assert.ok(!hits(real).includes('pr'));
  assert.ok(!hits('用 `gh` 開 PR 與合併、封存對話。').includes('pr'));
  assert.ok(!hits('照它的流程做這張票。開 PR 前先 rebase 到 dev。').includes('pr'));
  assert.ok(hits('幫我開 PR').includes('pr'));
  assert.ok(hits('請開 PR，本文寫 Closes #12').includes('pr'));
  assert.ok(hits('開 PR，base 是 dev').includes('pr'));
  assert.ok(hits('用 pr skill 寫本文').includes('pr'));
});

test('畫圖：需求清單裡的「要畫圖」是類別名稱，不是畫圖的派工', () => {
  const real = '題目涵蓋：完整流程的起點、小改動直接實作、金流或契約或法律類、要畫圖、要查法規、要市場調研、UI 改動、除錯、開 PR、回顧、交接。';
  const h = hits(real);
  assert.ok(!h.includes('diagram-design'));
  assert.ok(!h.includes('research'));
  assert.ok(!h.includes('pr'));
  assert.ok(hits('畫圖').includes('diagram-design'));
  assert.ok(hits('請畫圖並匯出 SVG').includes('diagram-design'));
  assert.ok(hits('畫一張流程圖').includes('diagram-design'));
});

test('tdd 與 code-review：實作派工列出的巢狀 skill 全文位置不觸發', () => {
  const real = '3. skill `tdd` 的全文：同一個外掛目錄下的 `skills/engineering/tdd/SKILL.md`。4. skill `code-review` 的全文：同一個外掛目錄下的 `skills/engineering/code-review/SKILL.md`。';
  const h = hits(real);
  assert.ok(!h.includes('tdd'));
  assert.ok(!h.includes('code-review'));
  assert.ok(hits('這張票用 tdd 做').includes('tdd'));
  assert.ok(hits('審閱照 code-review').includes('code-review'));
});

test('deep-research：協調者讀自己的 references 檔路徑不觸發', () => {
  const real = '先讀 deep-research 的 references 檔：.../skills/deep-research/references/researcher.md，照它寫報告。';
  assert.ok(!hits(real.replace('先讀 deep-research 的 references 檔：', '先讀 ')).includes('deep-research'));
  assert.ok(hits('用 deep-research 查競品').includes('deep-research'));
});

test('wayfinder：說「屬於 wayfinder 地圖 #336」是指地圖票，不是要立地圖', () => {
  const real = '這張票屬於 wayfinder 地圖 #336，結果會用來決定產權擁有方怎麼建模。';
  assert.ok(!hits(real).includes('wayfinder'));
  assert.ok(hits('用 wayfinder 立地圖').includes('wayfinder'));
});

// ---- #393：評估題剩下選錯的兩類。判準不得引用題目原句，也不得含題號。 ----

test('判準（#393）：只要圖、沒有要求給外行人看時，只選 diagram-design，不選 eli5', () => {
  for (const name of ['diagram-design', 'eli5']) {
    assert.match(criteria(name), /沒有要求給外行人看/, name);
    assert.match(criteria(name), /只選 `diagram-design`/, name);
  }
  assert.match(criteria('diagram-design'), /不選 `eli5`/);
});

test('判準（#393）：決策已經定案時用 to-spec，不再用 grilling 或 grill-with-docs 重新追問', () => {
  for (const name of ['to-spec', 'grilling', 'grill-with-docs']) {
    const c = criteria(name);
    assert.match(c, /決策已經定案/, name);
    assert.match(c, /`to-spec`/, name);
    assert.match(c, /不再用 `grilling` 或 `grill-with-docs`/, name);
  }
});

test('判準（#393）：新增的判準不含題號與家目錄路徑', () => {
  for (const name of ['diagram-design', 'eli5', 'to-spec', 'grilling', 'grill-with-docs']) {
    const c = criteria(name);
    assert.ok(!/\b[ref]\d{2}\b/.test(c), `${name} 含題號`);
    assert.ok(!/\/Users\//.test(c), `${name} 含家目錄路徑`);
  }
});

test('判準（#580）：to-spec 派給工人前，定案寫在票上或票屬於地圖；沒有票也沒有地圖時由主控做', () => {
  const c = criteria('to-spec');
  assert.match(c, /派給工人之前/);
  assert.match(c, /「【定案】」開頭的留言/);
  assert.match(c, /屬於一張地圖/);
  assert.match(c, /沒有票也沒有地圖[^\n]*主控在主對話做 `to-spec`，不派工/);
});

test('說明文件（#580）：摘要表與流程第一步卡與 to-spec 的派工判準一致，卡不超過 20 行', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  const card = readme.split('<!-- first-step-card:start -->')[1].split('<!-- first-step-card:end -->')[0].trim();
  assert.ok(card.split('\n').length <= 20);
  const item5 = card.split('\n').find((l) => /^\d+\. /.test(l) && l.includes('`to-spec`') && l.includes('【定案】'));
  assert.ok(item5, '卡缺 to-spec 那一條');
  assert.match(item5, /「【定案】」/);
  assert.match(item5, /主控在主對話做/);
  const row = readme.split('\n').find((l) => l.startsWith('| 決策已定案，要派 `to-spec` 給工人'));
  assert.ok(row, '摘要表缺這一列');
  assert.match(row, /「【定案】」開頭的留言/);
  assert.match(row, /主控在主對話做 `to-spec`/);
});
