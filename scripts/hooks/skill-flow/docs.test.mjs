// #318 的測試：說明文件與 AGENTS.md 規則段。
// 新對話會自動載入 AGENTS.md，所以只要它指向的檔案存在、規則寫明，新對話就不必讀交接文件。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const README = 'scripts/hooks/skill-flow/README.md';
const MAP = 'scripts/hooks/skill-flow/skill-map.json';
const TERMS = ['主控', '工作對話', '子代理', '工人', '對照表', '產出物', '閘門', '完成檢查表', '驗收者', '評估題', '載入紀錄', '旗標', '需求的決定', '技術的確認'];

const agents = read('AGENTS.md');
const readme = read(README);

test('AGENTS.md 指向對照表與說明文件，且兩者存在', () => {
  assert.ok(agents.includes(README));
  assert.ok(agents.includes(MAP));
  assert.ok(fs.existsSync(path.join(root, README)));
  assert.ok(fs.existsSync(path.join(root, MAP)));
});

test('AGENTS.md 寫明派工、載入、警告轉述與總開關規則', () => {
  for (const s of ['SKILL.md 位置', '必須先讀', '[skill-flow 警告]', 'enforce']) assert.ok(agents.includes(s), s);
});

test('說明文件寫出十四個詞的定義，GLOSSARY.md 不含這些定義', () => {
  const rows = readme.split('\n').filter((l) => l.startsWith('| '));
  for (const t of TERMS) assert.ok(rows.some((l) => l.startsWith(`| ${t} |`)), t);
  const glossary = read('GLOSSARY.md');
  for (const t of TERMS) assert.ok(!glossary.includes(`**${t}**`), `GLOSSARY.md 含有 ${t}`);
});

test('說明文件寫明 enforce 目前是 true，且與對照表一致', () => {
  const map = JSON.parse(read(MAP));
  assert.match(readme, /`enforce` 目前是 `true`/);
  assert.equal(map.enforce, true);
});

test('說明文件的程式檔名都存在', () => {
  const names = [...readme.matchAll(/`([a-z-]+\.mjs)`/g)].map((m) => m[1]);
  assert.ok(names.length > 0);
  for (const n of names) assert.ok(fs.existsSync(path.join(here, n)), n);
});

// 主控規則一節的某一條（以「- 」開頭到下一個項目前）
const controllerRule = (re) => {
  const section = readme.split('\n## 規則\n')[1]?.split('\n工人：')[0] ?? '';
  return section.split('\n').filter((l) => l.startsWith('- ')).find((l) => re.test(l));
};
const sentences = (line) => line.replace(/^- /, '').split('。').filter((s) => s.trim()).length;

test('主控規則：每個對話從地圖與票讀起，不再要求讀寫跨對話交接文件（#629）', () => {
  const rule = controllerRule(/從地圖與票讀起/);
  assert.ok(rule, '主控規則缺少「每個對話從地圖與票讀起」');
  assert.ok(rule.includes('每個對話'));
  assert.ok(sentences(rule) <= 2, '不超過兩句');
  const section = readme.split('\n## 規則\n')[1]?.split('\n## 詞彙')[0] ?? '';
  assert.ok(!/交接文件/.test(section), '規則一節不再提交接文件');
  assert.ok(!/接手時/.test(section), '規則一節不再有接手那一條');
});

test('主控規則：handoff 只在主對話執行，主控得啟動，用途限四種情況（#629、#702）', () => {
  const rule = controllerRule(/`handoff`/);
  assert.ok(rule, '主控規則缺少 handoff 那一條');
  assert.ok(rule.includes('只在主對話執行，主控得啟動，用途限四種情況'));
  assert.ok(!rule.includes('使用者下指令啟動'));
  assert.ok(sentences(rule) <= 2, '不超過兩句');
});

test('說明文件：報告位置的段落寫 repo 的 docs/research/，不再提絕對路徑與共用筆記（#629）', () => {
  const rule = readme.split('\n').find((l) => l.startsWith('- 調研（對照表標了 `reportRequired`'));
  assert.ok(rule, '找不到報告位置的段落');
  assert.ok(rule.includes('docs/research/'));
  assert.ok(!rule.includes('<絕對路徑>'));
  assert.ok(!rule.includes('共用筆記'));
  for (const kind of ['絕對路徑', '家目錄', '其他資料夾', '佔位']) assert.ok(rule.includes(kind), kind);
});

test('說明文件用詞：不用禁止詞，不含家目錄路徑與 emoji', () => {
  assert.ok(!readme.includes('不得'));
  assert.ok(!/(?<!對)應/.test(readme));
  assert.ok(!/\/Users\//.test(readme));
  assert.ok(!/\p{Extended_Pictographic}/u.test(readme));
});

test('流程的說明：模型的分工表與規格實作分開對話，附原話與票號（#652、#691）', () => {
  const wf = read('docs/agents/workflow.md');
  for (const row of ['| 使用者直接對話的主控 | Fable 或 Opus，由使用者開對話時選 |', '| 稽核：決定查核、程式審查的子代理、驗收者 | Opus |', '| 實作票的工人 | Sonnet |', '| 盤點與查資料 | Sonnet |']) {
    assert.ok(wf.includes(row), row);
  }
  assert.ok(wf.includes('規格與拆票在同一個對話'));
  assert.ok(!wf.includes('實作另開一個新對話，由使用者下指令啟動'), '#698 第 11 條取代 #652 的規則二');
  assert.ok(wf.includes('如果 context 還沒接近 30 萬 token，主控在同一個對話接著用 `implement-spec` 派工人實作'));
  assert.ok(wf.includes('如果 context 接近 30 萬 token，主控在階段的邊界停下，並寫出一行指令'));
  assert.ok(wf.includes('Fable 留給最複雜只有他可以處理的工作'));
  assert.ok(wf.includes('我在開新對話來實作'));
  assert.equal(wf.split('依據是 #652').length - 1, 2);
  assert.ok(wf.includes('#691'));
  assert.ok(wf.includes('取代 #652 原話中「只有我直接與你對話的用 fable」這一段'));
  assert.ok(wf.includes('使用者覺得工作複雜時用 Fable 開主控，其餘用 Opus。實作的對話用 Sonnet 開主控，票複雜時派工指定 Opus'));
  assert.ok(wf.includes('取代上面「實作的主控我會用 opus 開」這一句'));
  for (const quote of [
    'A 看起來比較合適，也就是說我的主控可能會用 fable / opus 來開啟。當我覺得比較複雜時，就用 Fable ，相反就用 opus',
    '實作的主控我會用 opus 開',
    '我主要是要解決 Fable 的用量問題',
  ]) {
    assert.ok(wf.includes(quote), quote);
  }
  // 依據 #691 的 Out of Scope：同一個對話中途換模型的做法不寫進流程的說明。
  assert.ok(!wf.includes('中途換模型'));
});

test('派工範本：稽核類指定 Opus，實作與盤點指定 Sonnet（#652）', () => {
  const tpl = read('scripts/hooks/skill-flow/dispatch-template.md');
  assert.match(tpl, /稽核類的子代理[^\n]*指定 Opus[^\n]*實作與盤點[^\n]*指定 Sonnet/);
});
