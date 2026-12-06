// #695 的測試：對照表加入 wizard 與 codebase-design。
// 兩處接縫：對照表的內容，與派工閘門對一則派工指令的判斷。用固定事件樣本，紀錄一律寫進暫存目錄。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluateDispatchRoles, executorsOf, MAIN_ONLY_MESSAGE_HINT } from './dispatch-roles.mjs';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const map = loadMap();
const byName = new Map(map.skills.map((e) => [e.name, e]));
const hits = (prompt) => map.skills.filter((e) => e.triggers.some((t) => new RegExp(t, 'i').test(prompt))).map((e) => e.name);

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));

/** 對照表每個 skill 在假家目錄放一份 SKILL.md。專案內的 skill 放在假根目錄。 */
function makeFiles() {
  const home = tmp('home');
  const root = tmp('root');
  const paths = {};
  for (const e of map.skills) {
    const file = e.skillMd.startsWith('~/')
      ? path.join(home, e.skillMd.slice(2).replace(/\*/g, 'x'))
      : path.join(root, e.skillMd.replace(/\*/g, 'x'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${e.name}\n`);
    paths[e.name] = file;
  }
  return { home, root, paths };
}
const { home, root, paths } = makeFiles();
process.env.SKILL_FLOW_ROOT = root;

const dispatch = (skillLine, extra = {}) => {
  const prompt = [`skill：${skillLine}`, `SKILL.md：${Object.values(extra.paths ?? {}).join(' ')}`, '票號：#695', '完成條件：回報'].join('\n');
  const event = { session_id: 's695', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '工作', prompt } };
  return evaluateDispatchRoles(event, map, { home, logDir: tmp('log') });
};

test('對照表列出 wizard 與 codebase-design，每一項有情境、SKILL.md 位置、在哪裡用與判準', () => {
  for (const name of ['wizard', 'codebase-design']) {
    const e = byName.get(name);
    assert.ok(e, `對照表缺少 ${name}`);
    assert.ok(e.scenario && !/[。.]$/.test(e.scenario), `${name} 的情境必須有內容，句尾不加句號`);
    assert.equal(e.skillMd, `~/.claude/plugins/cache/*/mattpocock-skills/*/skills/*/${name}/SKILL.md`);
    assert.ok(typeof e.runIn === 'string' && executorsOf(e).length > 0, `${name} 缺在哪裡用`);
    assert.ok(Array.isArray(e.criteria) && e.criteria.length > 0, `${name} 缺判準`);
    assert.equal(e.artifact, null, `${name} 沒有負責的產出物`);
    assert.equal(e.stage, undefined, `${name} 不設階段`);
  }
});

test('wizard 只在主對話用；codebase-design 在主對話、工作對話或子代理用', () => {
  assert.deepEqual(executorsOf(byName.get('wizard')), ['主對話']);
  assert.deepEqual(executorsOf(byName.get('codebase-design')), ['主對話', '工作對話', '子代理']);
});

test('wizard 的判準寫明：只有使用者能做才用、自己能做的直接做、密碼不經手、腳本放暫存目錄、資料遷移走完整流程', () => {
  const c = byName.get('wizard').criteria.join('\n');
  assert.match(c, /只有使用者能做/);
  assert.match(c, /自己能做[^\n]*不用 `wizard`/);
  assert.match(c, /密碼、金鑰與驗證碼由使用者/);
  assert.match(c, /repo 以外的暫存目錄/);
  assert.match(c, /`implement`/);
  assert.match(c, /資料遷移/);
  assert.match(c, /完整流程/);
  assert.ok(!c.includes('資料搬移'), '用詞必須是資料遷移');
});

test('codebase-design 的判準寫明：何時載入、是查用詞的參考不單獨派工、產品用詞以 GLOSSARY.md 為準', () => {
  const c = byName.get('codebase-design').criteria.join('\n');
  assert.match(c, /介面/);
  assert.match(c, /測試下在哪裡/);
  assert.match(c, /參考/);
  assert.match(c, /不單獨為它派工/);
  assert.match(c, /GLOSSARY\.md/);
});

test('wizard 的比對樣式只認反引號包住的名稱與「wizard skill」，畫面的 wizard 不誤中', () => {
  assert.ok(hits('用 `wizard` 帶使用者設定金鑰').includes('wizard'));
  assert.ok(hits('請用 wizard skill 帶使用者做').includes('wizard'));
  assert.ok(!hits('改 NewContractWizard 的第二步').includes('wizard'));
  assert.ok(!hits('建約 wizard 的畫面加欄位').includes('wizard'));
});

test('codebase-design 的比對樣式照 tdd 的寫法，反引號與路徑裡的名稱不觸發', () => {
  assert.ok(hits('先用 codebase-design 查用詞').includes('codebase-design'));
  assert.ok(!hits('SKILL.md：/x/skills/codebase-design/SKILL.md').includes('codebase-design'));
  assert.ok(!hits('巢狀 skill `codebase-design`').includes('codebase-design'));
});

test('派工閘門：派 wizard 被擋下，理由是必須留在主對話，不是不在對照表', () => {
  const r = dispatch('wizard', { paths: { wizard: paths.wizard } });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'main-conversation-only');
  assert.equal(r.skill, 'wizard');
  assert.match(r.message, /留在主對話/);
  assert.ok(r.message.includes(MAIN_ONLY_MESSAGE_HINT));
  assert.ok(!/不在對照表/.test(r.message));
});

test('派工閘門：codebase-design 的名稱與位置檢查通過（只查名稱與位置，不代表建議單獨派 codebase-design）', () => {
  const r = dispatch('codebase-design', { paths: { 'codebase-design': paths['codebase-design'] } });
  assert.equal(r.action, 'allow');
  assert.notEqual(r.reason, 'unknown-skill');
});

const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
const template = fs.readFileSync(path.join(here, 'dispatch-template.md'), 'utf8');
const rolesSource = fs.readFileSync(path.join(here, 'dispatch-roles.mjs'), 'utf8');
const rulesSection = readme.slice(readme.indexOf('## 規則'), readme.indexOf('## 詞彙'));

test('README 的規則：主對話限定的清單含 wizard，寫出原因，要求留在主對話的數字改成前五個', () => {
  assert.ok(rulesSection.includes('（`wayfinder`、`product-brainstorming`、`grilling`、`grill-with-docs`、`wizard`、`handoff`）'));
  assert.match(rulesSection, /`wizard`[^\n]*只有使用者能做的步驟/);
  assert.ok(!rulesSection.includes('前四個要求留在主對話'));
  assert.match(rulesSection, /前五個要求留在主對話/);
});

test('README 的規則：工人與閘門的工人規則都寫「或只有使用者能做的步驟」，並保留由主控決定是否問使用者', () => {
  assert.ok(rulesSection.includes('遇到需要使用者決定的問題，或只有使用者能做的步驟，回報主控，由主控決定是否問使用者。'));
  assert.ok(rulesSection.includes('工人遇到需要使用者決定的問題，或只有使用者能做的步驟時，把問題與建議寫在回報裡送回主控。'));
});

test('派工範本：另加 wizard 必須留在主對話一條，工人規則加上只有使用者能做的步驟，原有一條不變', () => {
  assert.ok(template.includes('只有使用者能做的步驟（`wizard`）必須留在主對話，派工指令不指名它。'));
  assert.ok(template.includes('立地圖、關票、對打收斂與定案（`wayfinder`、`product-brainstorming`、`grilling`、`grill-with-docs`）必須留在主對話，派工指令不指名它們。'));
  assert.ok(template.includes('工人遇到需要使用者決定的問題，或只有使用者能做的步驟時，必須停下'));
});

test('dispatch-roles.mjs 的檔頭註解列出 wizard', () => {
  const head = rolesSource.split('\n').slice(0, 8).join('\n');
  assert.match(head, /wizard/);
});

test('README 的步驟查證表說明段寫 22 個 skill，有 codebase-design 的列，wizard 不在表內', () => {
  const section = readme.slice(readme.indexOf('### 步驟查證表'), readme.indexOf('### 指派紀錄與綁定'));
  const count = map.skills.filter((e) => /工作對話|子代理/.test(e.runIn ?? '')).length;
  assert.ok(section.includes(`執行者含工作對話或子代理的 ${count} 個 skill`), `說明段的數量必須等於對照表的 ${count}`);
  assert.ok(section.includes('| `codebase-design` |'));
  assert.ok(!section.includes('| `wizard` |'));
});
