// #705 的測試：說明文件改成新的分工（規格 #699，決定在 #698）。
// 縫：repo 內的文件與對照表。測試只比對文件的說法，不執行程式。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const WF = 'docs/agents/workflow.md';
const README = 'scripts/hooks/skill-flow/README.md';
const TEMPLATE = 'scripts/hooks/skill-flow/dispatch-template.md';
const MAP = 'scripts/hooks/skill-flow/skill-map.json';

const wf = read(WF);
const readme = read(README);
const template = read(TEMPLATE);
const agents = read('AGENTS.md');
const map = JSON.parse(read(MAP));

/** 取某個標題（任何層級）到下一個同層或更高層標題之間的內容。 */
const section = (text, title) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+ /, '').trim() === title);
  if (start === -1) return '';
  const level = lines[start].match(/^#+/)[0].length;
  const out = [];
  let fenced = false;
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('```')) fenced = !fenced;
    const m = fenced ? null : l.match(/^(#+) /);
    if (m && m[1].length <= level) break;
    out.push(l);
  }
  return out.join('\n');
};

test('分工：需求的決定由使用者回答，主控不替使用者回答，一個對話一張票（#698 第 5 條）', () => {
  const s = section(wf, '分工');
  assert.ok(s.includes('需求的決定由使用者回答'));
  assert.ok(s.includes('主控不替使用者回答需求的決定'));
  assert.ok(s.includes('使用者維持一個對話處理一張 `wayfinder` 的票'));
});

test('分工：地圖結束之後由主控自己啟動與派工七個 skill，並交出證明（#698 第 6 條）', () => {
  const s = section(wf, '分工');
  for (const skill of ['to-spec', 'to-tickets', 'implement', 'implement-spec', 'code-review', 'pr', 'retro']) {
    assert.ok(s.includes(`\`${skill}\``), skill);
  }
  assert.ok(s.includes('主控自己啟動與派工'));
  assert.ok(s.includes('主控自己交出證明'));
  assert.ok(s.includes('使用者仍得自己下指令'));
  assert.ok(s.includes('主控在每則回覆寫出建議的指令'));
});

test('分工：技術的確認由主控決定，並列在證明裡；偏離 Matt 的原文要寫明（#698 第 7 條）', () => {
  const s = section(wf, '分工');
  assert.ok(s.includes('技術的確認由主控決定'));
  assert.ok(s.includes('主控必須把這些技術的選擇列在交給使用者的證明裡'));
  assert.ok(s.includes('偏離 Matt 的原文'));
});

test('分工：主控只在三種情況停下來找使用者（#698 第 8 條，#620 加第 2 種）', () => {
  const s = section(agents, '分工');
  assert.ok(s.includes('主控只在三種情況停下來找使用者'));
  assert.ok(s.includes('缺一個需求的決定，而且地圖與定案留言裡都找不到'));
  assert.ok(s.includes('要付費、永久刪除資料或對外發佈之前'));
  assert.ok(s.includes('做完，交證明'));
  assert.ok(section(wf, '分工').includes('`AGENTS.md` 的「分工」'));
  assert.ok(!wf.includes('主控只在兩種情況停下來找使用者'));
});

test('practices.md 的「成果併入 dev」：CI 通過後由主控合併，閘門擋直接推送與強制推送；AGENTS.md 指到它', () => {
  const s = section(read('docs/agents/practices.md'), '成果併入 `dev`');
  assert.ok(agents.includes('`docs/agents/practices.md` 的「成果併入 `dev`」'));
  for (const c of ['CI 全部通過後由主控合併', '使用者不 push', '#680', '#453', '強制推送']) assert.ok(s.includes(c), c);
});

test('分工：主控得啟動 handoff，用途限四種情況，只能在主對話執行（#698 第 9 條）', () => {
  const s = section(wf, '分工');
  assert.ok(s.includes('主控得啟動 `handoff`'));
  for (const c of ['換工具', '換目錄或換 repo', '交給同事', '做到一半分出旁支']) assert.ok(s.includes(c), c);
  assert.ok(s.includes('`handoff` 只能在主對話執行'));
});

test('分工：旗標被蓋回來時，第一則回覆告訴使用者並附重套指令，改讀原檔全文，指向 README 的新一節', () => {
  const s = section(wf, '分工');
  assert.ok(s.includes('disable-model-invocation: true'));
  assert.ok(s.includes('第一則回覆告訴使用者'));
  assert.ok(s.includes('重套指令'));
  assert.ok(s.includes('改讀 skill 原檔全文'));
  assert.ok(s.includes('「旗標與重套指令」'));
  assert.ok(readme.includes('\n## 旗標與重套指令\n'));
});

test('實作的對話：30 萬 token 以內同一個對話派工人，接近時在邊界停下寫一行指令（#698 第 11 條）', () => {
  const s = section(wf, '規格與實作的對話');
  assert.ok(s.includes('#698 的第 11 條'));
  assert.ok(s.includes('如果 context 還沒接近 30 萬 token，主控在同一個對話接著用 `implement-spec` 派工人實作'));
  assert.ok(s.includes('如果 context 接近 30 萬 token，主控在階段的邊界停下，並寫出一行指令'));
  assert.ok(s.includes('使用者開新對話，貼上那一行指令'));
  assert.ok(!s.includes('由使用者下指令啟動'));
});

test('使用者得下的指令：寫成使用者得下，主控自己啟動；不再說這些 skill 只能由人啟動', () => {
  const s = section(wf, '使用者得下的指令');
  assert.ok(s.includes('主控自己啟動這些 skill，使用者不必輸入'));
  assert.ok(s.includes('使用者想自己啟動'));
  assert.ok(!wf.includes('每一步要下的指令'));
  assert.ok(!wf.includes('slash 指令'));
  assert.ok(!wf.includes('需求這一半由使用者啟動'));
  assert.ok(!wf.includes('實作這一半由主控負責'));
});

test('看不懂與釐清：wait-what 與 grill-me 寫用法，teach 不寫（#698 第 10 條）', () => {
  const s = section(wf, '看不懂與釐清');
  assert.ok(s.includes('使用者說看不懂時，主控得直接使用 `wait-what`'));
  assert.ok(s.includes('工作上需要和使用者釐清時，主控得直接使用 `grill-me`'));
  assert.ok(!wf.includes('teach'), '流程說明不寫 teach 的用法');
});

test('回報的規則：票一律寫成「#編號 加標題」', () => {
  const s = section(wf, '回報的規則');
  assert.ok(s.includes('主控向使用者回報時，票一律寫成「#編號 加標題」'));
});

test('模型的分工表不變（#652 規則一、#691）', () => {
  for (const row of [
    '| 工作 | 模型 |',
    '| 使用者直接對話的主控 | Fable 或 Opus，由使用者開對話時選 |',
    '| 稽核：決定查核、程式審查的子代理、驗收者 | Opus |',
    '| 實作票的工人 | Sonnet |',
    '| 盤點與查資料 | Sonnet |',
  ]) {
    assert.ok(wf.includes(row), row);
  }
});

test('詞彙：旗標、需求的決定、技術的確認有定義，詞數是十四個', () => {
  assert.ok(readme.includes('規格用到十四個 `GLOSSARY.md` 沒有的詞'));
  const rows = readme.split('\n').filter((l) => l.startsWith('| '));
  const flag = rows.find((l) => l.startsWith('| 旗標 |'));
  assert.ok(flag && flag.includes('`disable-model-invocation: true`') && flag.includes('不在主控的 skill 清單裡'));
  const need = rows.find((l) => l.startsWith('| 需求的決定 |'));
  assert.ok(need && need.includes('產品要做什麼的決定') && need.includes('`wayfinder` 的決策票'));
  const tech = rows.find((l) => l.startsWith('| 技術的確認 |'));
  assert.ok(tech && tech.includes('怎麼做的確認') && tech.includes('`to-spec` 的測試接縫'));
  const termRows = section(readme, '詞彙').split('### 規格 #658')[0].split('\n').filter((l) => /^\| [^|-]/.test(l) && !l.startsWith('| 詞 |'));
  assert.equal(termRows.length, 14);
});

test('README 新的一節：旗標名單與對照表一致，寫出開場檢查、重套指令、驗證步驟與做法 B 的條件', () => {
  const s = section(readme, '旗標與重套指令');
  assert.ok(s.length > 0);
  assert.equal(map.flagSkills.length, 15);
  for (const name of map.flagSkills) assert.ok(s.includes(`\`${name}\``), `名單缺 ${name}`);
  assert.ok(s.includes('`setup-matt-pocock-skills` 不在名單'));
  assert.ok(s.includes('`flagSkills`'));
  const startup = section(s, '開場檢查（#704）');
  assert.ok(startup.includes('主控必須在第一則回覆把警告轉述給使用者'));
  assert.ok(startup.includes('主控不自己執行重套指令，除非使用者要求'));
  const reapply = section(s, '重套指令（#700）');
  for (const t of ['npm run skill-flow:reapply-flags', '--check', '`SKILL_FLOW_HOME`', '已拿掉', '本來就沒有', '找不到']) {
    assert.ok(reapply.includes(t), t);
  }
  const verify = section(s, '使用者的驗證步驟');
  assert.ok(verify.includes('預期結束碼是 0') && verify.includes('mattpocock-skills:to-tickets'));
  const b = section(s, '改用做法 B 的條件');
  assert.ok(b.includes('做法 A 的試驗不成功時，改用做法 B'));
  assert.ok(b.includes('使用者自己的一份 Matt 外掛複本'));
});

test('README：沒有 #705 之前的舊句子（完整說明在 #705、包裝 skill 的已合併項目）', () => {
  assert.ok(!readme.includes('完整說明在 #705'));
  assert.ok(!readme.includes('、包裝 skill。'));
  assert.ok(!readme.includes('它包裝了 `grilling`'));
});

test('說明文件與派工範本沒有「handoff 只能由使用者啟動」，也沒有使用者啟動的說法', () => {
  for (const [name, text] of [[WF, wf], [README, readme], [TEMPLATE, template]]) {
    assert.ok(!/handoff[^。\n]*只能由使用者啟動/.test(text), `${name} 含「handoff 只能由使用者啟動」`);
    assert.ok(!text.includes('只能由使用者啟動'), `${name} 含「只能由使用者啟動」`);
    assert.ok(!text.includes('使用者下指令啟動'), `${name} 含「使用者下指令啟動」`);
  }
  assert.ok(template.includes('`handoff` 只在主對話執行，主控得啟動，用途限四種情況，派工指令不指名它'));
});

test('AGENTS.md 的流程指標沒有「使用者下一步要下什麼指令」的舊說法，仍指向流程的說明', () => {
  assert.ok(!agents.includes('不確定使用者下一步要下什麼指令'));
  assert.ok(agents.includes('不確定誰啟動哪個 skill、主控何時停下、使用者得下什麼指令'));
  assert.ok(agents.includes('`docs/agents/workflow.md`'));
  assert.ok(!agents.includes('只能由使用者啟動'));
});

test('新寫的兩份文件：不含破折號與 emoji', () => {
  for (const [name, text] of [[WF, wf], [README, readme]]) {
    assert.ok(!/[—–]|──/.test(text), `${name} 含破折號`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(text), `${name} 含 emoji`);
  }
});
