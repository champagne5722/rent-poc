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
const TERMS = ['主控', '工作對話', '子代理', '工人', '對照表', '產出物', '閘門', '完成檢查表', '驗收者', '評估題', '載入紀錄'];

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

test('說明文件寫出十一個詞的定義，GLOSSARY.md 不含這些定義', () => {
  const rows = readme.split('\n').filter((l) => l.startsWith('| '));
  for (const t of TERMS) assert.ok(rows.some((l) => l.startsWith(`| ${t} |`)), t);
  const glossary = read('GLOSSARY.md');
  for (const t of TERMS) assert.ok(!glossary.includes(`**${t}**`), `GLOSSARY.md 含有 ${t}`);
});

test('說明文件寫明 enforce 目前是 false，且與對照表一致', () => {
  const map = JSON.parse(read(MAP));
  assert.match(readme, /`enforce` 目前是 `false`/);
  assert.equal(map.enforce, false);
});

test('說明文件的程式檔名都存在', () => {
  const names = [...readme.matchAll(/`([a-z-]+\.mjs)`/g)].map((m) => m[1]);
  assert.ok(names.length > 0);
  for (const n of names) assert.ok(fs.existsSync(path.join(here, n)), n);
});

test('說明文件用詞：不用禁止詞，不含家目錄路徑與 emoji', () => {
  assert.ok(!readme.includes('不得'));
  assert.ok(!/(?<!對)應/.test(readme));
  assert.ok(!/\/Users\//.test(readme));
  assert.ok(!/\p{Extended_Pictographic}/u.test(readme));
});
