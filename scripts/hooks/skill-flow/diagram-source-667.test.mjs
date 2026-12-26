// #667 的測試：S1-02 交給使用者的圖必須在三個固定位置，並對得到票。接縫是 runCheck 的入口與 tool-gate.mjs。
// GitHub 的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
// 案例的出處：#667 的驗收條件。沒有真實案例，最接近的假操作是交一張來源檔在三個位置以外的圖。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { classifyPath, collectPaths, createDiagramSourceCheck } from './diagram-source-checks.mjs';
import { decisionLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-02': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-02': { status: 'log-only' } } };
const ROOT = '/repo';

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-667-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const ev = (tool_name, tool_input) => ({ session_id: 's667', hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: ROOT });

const ATLAS = (rows) =>
  ['# rent-poc 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, ''].join('\n');
const ROW = (id, source, basis) => `| ${id} | 工作流程 | 標題 | 問題 | 定案 2026-12-06 | \`${source}\` | ${basis} |`;
const DECISION = { body: '【定案】照建議。\n圖的答案：畫，不放圖冊。使用者原話：「不放」' };
const ANSWER_ATLAS = { body: '【定案】照建議。\n圖的答案：畫，放圖冊。使用者原話：「放」' };

const make = ({ tickets = {}, comments = {}, atlas = ATLAS([]), unavailable = false } = {}) =>
  createDiagramSourceCheck({
    repoRoots: [ROOT],
    ticketExists: (n) => {
      if (unavailable) throw new GithubUnavailable();
      return tickets[n] ?? false;
    },
    fetchComments: (n) => {
      if (unavailable) throw new GithubUnavailable();
      if (!(n in comments)) throw new GithubUnavailable('沒有假資料');
      return comments[n];
    },
    readAtlas: () => atlas,
  });

const run = async (check, event, map = mapBlock) => {
  const { dir, env } = setup();
  const r = await runCheck(check, event, map, { env });
  return { r, dir, records: readJsonl(decisionLogPath(dir, 's667')) };
};

// ---------- 解析 ----------
test('收集路徑：file_path、path、files 陣列的 path 與字串', () => {
  assert.deepEqual(collectPaths({ file_path: '/a/b.svg' }), ['/a/b.svg']);
  assert.deepEqual(collectPaths({ files: [{ as: 'index.html', path: '/a/index.html' }, '/a/c.png'] }), ['/a/index.html', '/a/c.png']);
  assert.deepEqual(collectPaths({ content: '<html>內文不算路徑</html>' }), []);
});

test('分類路徑：三個固定位置與其他', () => {
  assert.deepEqual(classifyPath('docs/design-atlas/diagrams/proof-registry.svg'), { kind: 'atlas', source: 'docs/design-atlas/diagrams/proof-registry' });
  assert.deepEqual(classifyPath('docs/design-atlas/index.html'), { kind: 'atlas-page' });
  assert.deepEqual(classifyPath('docs/km/dist/index.html'), { kind: 'km-page' });
  // 只補送一張圖或整個資料夾，也是在發佈知識庫（#1688）
  assert.equal(classifyPath('docs/km/dist/img/d-01.png').kind, 'km-page');
  assert.equal(classifyPath('docs/km/dist').kind, 'km-page');
  assert.equal(classifyPath('docs/km/dist-old/index.html').kind, 'outside');
  assert.deepEqual(classifyPath('docs/diagrams/drafts/700/a.html'), { kind: 'draft', ticket: 700 });
  assert.deepEqual(classifyPath('docs/diagrams/decided/622/a.png'), { kind: 'decided', ticket: 622 });
  assert.equal(classifyPath('docs/diagrams/drafts/abc/a.svg').kind, 'bad-folder');
  assert.equal(classifyPath('tmp/a.svg').kind, 'outside');
  assert.equal(classifyPath('docs/diagrams/drafts-old/1/a.svg').kind, 'outside');
});

// ---------- 擋下的案例 ----------
test('#667 假操作：交一張來源檔在三個位置以外的圖，被擋下並寫出補法', async () => {
  const { r, records } = await run(make(), ev('SendUserFile', { file_path: '/tmp/diagram-flow.svg' }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'outside-fixed-locations');
  assert.match(r.message, /S1-02/);
  assert.match(r.message, /docs\/diagrams\/drafts\/<票號>\//);
  assert.match(r.message, /docs\/diagrams\/decided\/<票號>\//);
  assert.match(r.message, /docs\/design-atlas\/diagrams\//);
  assert.equal(records[0].check, 'S1-02');
  assert.equal(records[0].action, 'block');
  assert.ok(!JSON.stringify(records).includes('/tmp/diagram-flow.svg'), '紀錄不含路徑');
});

test('#667 草案圖的資料夾名稱的票號查不到票：擋下', async () => {
  const { r } = await run(make({ tickets: { 700: false } }), ev('SendUserFile', { file_path: `${ROOT}/docs/diagrams/drafts/700/a.png` }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'draft-ticket-not-found');
  assert.match(r.message, /#700/);
});

test('#667 草案圖的資料夾名稱不是票號：擋下', async () => {
  const { r } = await run(make(), ev('SendUserFile', { file_path: `${ROOT}/docs/diagrams/drafts/abc/a.png` }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'folder-not-ticket');
});

test('#667 不放圖冊的定案圖：那張票沒有定案留言，擋下', async () => {
  const { r } = await run(make({ tickets: { 622: true }, comments: { 622: [{ body: '一般留言' }] } }), ev('SendUserFile', { file_path: `${ROOT}/docs/diagrams/decided/622/a.svg` }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'decided-no-decision-comment');
  assert.match(r.message, /【定案】/);
});

test('#667 設計圖冊的圖：不在目錄，擋下', async () => {
  const { r } = await run(make({ atlas: ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/other', '#585')]) }), ev('SendUserFile', { file_path: `${ROOT}/docs/design-atlas/diagrams/x.svg` }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'not-in-atlas-directory');
});

test('#667 設計圖冊的圖：「依據」是空的，擋下', async () => {
  const { r } = await run(make({ atlas: ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/x', ' ')]) }), ev('SendUserFile', { file_path: `${ROOT}/docs/design-atlas/diagrams/x.svg` }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'atlas-row-without-basis');
});

test('#667 發佈知識庫：目錄有一列對不到「畫，放圖冊」的答案，擋下', async () => {
  const check = make({ atlas: ATLAS([ROW('D-13', 'docs/design-atlas/diagrams/x', '#900')]), comments: { 900: [{ body: '【定案】\n圖的答案：不畫。使用者原話：「不用」' }] } });
  const { r } = await run(check, ev('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html', path: `${ROOT}/docs/km/dist/index.html` }] }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'km-page-rows-invalid');
  assert.match(r.message, /D-13/);
});

// ---------- 放行的案例 ----------
test('#667 照規則做：草案圖的票查得到，放行', async () => {
  const { r } = await run(make({ tickets: { 700: true } }), ev('SendUserFile', { file_path: `${ROOT}/docs/diagrams/drafts/700/a.png` }));
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'draft-ticket-found');
});

test('#667 照規則做：不放圖冊的定案圖，那張票有定案留言，放行', async () => {
  const { r } = await run(make({ tickets: { 622: true }, comments: { 622: [DECISION] } }), ev('SendUserFile', { file_path: `${ROOT}/docs/diagrams/decided/622/a.svg` }));
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'decided-comment-found');
});

test('#667 照規則做：設計圖冊的圖在目錄且依據不空，放行', async () => {
  const { r } = await run(make({ atlas: ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/x', '#585、#587')]) }), ev('SendUserFile', { file_path: `${ROOT}/docs/design-atlas/diagrams/x.png` }));
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'atlas-row-found');
});

test('#667 照規則做：發佈知識庫，每一列都有「畫，放圖冊」的答案，放行', async () => {
  const check = make({ atlas: ATLAS([ROW('D-13', 'docs/design-atlas/diagrams/x', '#900')]), comments: { 900: [ANSWER_ATLAS] } });
  const { r } = await run(check, ev('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html', path: `${ROOT}/docs/km/dist/index.html` }] }));
  assert.equal(r.action, 'allow');
});

test('#667 對話內的示意沒有來源檔：只記錄，不擋', async () => {
  const { r, records } = await run(make(), ev('mcp__visualize__show_widget', { title: 'x', widget_code: '<svg/>' }));
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'in-chat-sketch');
  assert.equal(records[0].action, 'allow');
});

test('不是圖的檔案與沒有路徑的發佈：放行', async () => {
  assert.equal((await run(make(), ev('SendUserFile', { file_path: '/tmp/report.md' }))).r.reason, 'not-a-design-diagram');
  assert.equal((await run(make(), ev('mcp__claude-artifacts__publish_version', { content: '<html></html>' }))).r.reason, 'no-diagram-file');
});

test('查不到 GitHub 時放行並留 github-unavailable', async () => {
  const { r } = await run(make({ unavailable: true }), ev('SendUserFile', { file_path: `${ROOT}/docs/diagrams/drafts/700/a.png` }));
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
});

test('狀態是 log-only 時只記錄，不擋下', async () => {
  const { r, records } = await run(make(), ev('SendUserFile', { file_path: '/tmp/diagram-flow.svg' }), mapLog);
  assert.equal(r.action, 'warn');
  assert.equal(records[0].status, 'log-only');
});


// ---------- #667 試跑後的修正：哪些檔算設計圖 ----------
test('#667 試跑誤擋：畫面截圖、原型、報告圖、tool-results、~/Library 的檔不是設計圖，只記錄', async () => {
  const paths = [
    '/Users/x/old-notes/shots/612/home.png',
    '/Users/x/prototypes/602/index.html',
    '/Users/x/prototypes/602/photo.png',
    '/Users/x/reports/2026/chart.png',
    '/Users/x/.claude/projects/p/s/tool-results/abc.png',
    '/Users/x/Library/Application Support/Claude/shot.png',
  ];
  for (const p of paths) {
    const { r } = await run(make(), ev('SendUserFile', { files: [p] }));
    assert.equal(r.action, 'allow', p);
    assert.equal(r.reason, 'not-a-design-diagram', p);
  }
});

test('#667 試跑誤擋：docs/manual/ 底下的圖是手冊的成品，只記錄', async () => {
  const { r } = await run(make(), ev('SendUserFile', { files: [`${ROOT}/docs/manual/assets/diagrams/flow.svg`] }));
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'manual-diagram-record-only');
});

test('#667 試跑該擋：真正的設計圖在位置以外（舊共用筆記的 diagrams/、暫存目錄的選項圖與圖冊）', async () => {
  const paths = [
    '/Users/x/old-notes/diagrams/flow.svg',
    '/private/tmp/s/scratchpad/ticket-609-options/a.html',
    '/private/tmp/s/scratchpad/atlas/index.html',
    '/private/tmp/s/scratchpad/x.drawio',
    '/private/tmp/s/scratchpad/x.mmd',
  ];
  for (const p of paths) {
    const { r } = await run(make(), ev('SendUserFile', { files: [p] }));
    assert.equal(r.action, 'block', p);
    assert.equal(r.reason, 'outside-fixed-locations', p);
  }
  const art = await run(make(), ev('Artifact', { file_path: '/private/tmp/s/scratchpad/Diagram-final.PDF' }));
  assert.equal(art.r.action, 'block');
});


// ---------- #667 試跑後的修正：照發佈步驟複製到暫存資料夾的檔，內容相同就當成原檔 ----------
const repoWithAtlas = () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-667-repo-'));
  fs.mkdirSync(path.join(repo, 'docs/design-atlas/diagrams'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/design-atlas/index.html'), '<html>圖冊</html>');
  fs.mkdirSync(path.join(repo, 'docs/km/dist'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/km/dist/index.html'), '<html>知識庫</html>');
  fs.writeFileSync(path.join(repo, 'docs/design-atlas/diagrams/x.png'), Buffer.from([1, 2, 3, 4]));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-667-scratch-'));
  fs.mkdirSync(path.join(scratch, 'atlas/img'), { recursive: true });
  return { repo, scratch };
};
const withRepo = (repo, atlas) =>
  createDiagramSourceCheck({ repoRoots: [repo], ticketExists: () => true, fetchComments: () => [ANSWER_ATLAS], readAtlas: () => atlas });
const publish = (scratch) => ev('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html', path: `${scratch}/atlas/index.html` }, { as: 'img/d-01.png', path: `${scratch}/atlas/img/d-01.png` }] });

test('#667 試跑誤擋：發佈前把頁面與 PNG 複製到暫存資料夾的 atlas/ 與 atlas/img/，內容相同，放行', async () => {
  const { repo, scratch } = repoWithAtlas();
  fs.copyFileSync(path.join(repo, 'docs/km/dist/index.html'), path.join(scratch, 'atlas/index.html'));
  fs.copyFileSync(path.join(repo, 'docs/design-atlas/diagrams/x.png'), path.join(scratch, 'atlas/img/d-01.png'));
  const check = withRepo(repo, ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/x', '#900')]));
  const { r } = await run(check, publish(scratch));
  assert.equal(r.action, 'allow', r.message);
});

test('#667 內容不同的複本仍被擋下', async () => {
  const { repo, scratch } = repoWithAtlas();
  fs.copyFileSync(path.join(repo, 'docs/km/dist/index.html'), path.join(scratch, 'atlas/index.html'));
  fs.writeFileSync(path.join(scratch, 'atlas/img/d-01.png'), Buffer.from([9, 9, 9]));
  const check = withRepo(repo, ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/x', '#900')]));
  const { r } = await run(check, publish(scratch));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'outside-fixed-locations');
});

test('#667 內容相同，但原檔不在目錄：照原檔判斷而被擋下', async () => {
  const { repo, scratch } = repoWithAtlas();
  fs.copyFileSync(path.join(repo, 'docs/design-atlas/diagrams/x.png'), path.join(scratch, 'atlas/img/d-01.png'));
  const { r } = await run(withRepo(repo, ATLAS([])), ev('SendUserFile', { files: [`${scratch}/atlas/img/d-01.png`] }));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'not-in-atlas-directory');
});

// ---------- #1688：圖冊只在知識庫看 ----------
test('#1688 發佈獨立的圖冊頁被擋下，訊息指到知識庫；內容相同的複本換了檔名也擋', async () => {
  const { repo, scratch } = repoWithAtlas();
  const check = withRepo(repo, ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/x', '#900')]));
  const copy = path.join(scratch, 'page.html');
  fs.copyFileSync(path.join(repo, 'docs/design-atlas/index.html'), copy);
  for (const file of [path.join(repo, 'docs/design-atlas/index.html'), copy]) {
    const { r } = await run(check, ev('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html', path: file }] }));
    assert.equal(r.action, 'block', file);
    assert.equal(r.reason, 'standalone-atlas-page', file);
    assert.match(r.message, /docs\/km\/README\.md/);
  }
});

test('#1688 一次發佈很多個知識庫的檔，目錄只讀一次，讀的是建置它的工作資料夾；dist 裡的舊圖不會讓位置以外的複本放行', async () => {
  const { repo, scratch } = repoWithAtlas();
  spawnSync('git', ['init', '-q'], { cwd: repo });
  const read = [];
  const check = createDiagramSourceCheck({ repoRoots: [repo], ticketExists: () => true, fetchComments: () => [ANSWER_ATLAS], readAtlas: ({ cwd }) => (read.push(fs.realpathSync(cwd)), ATLAS([ROW('D-01', 'docs/design-atlas/diagrams/x', '#900')])) });
  fs.mkdirSync(path.join(repo, 'docs/km/dist/img'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/km/dist/img/d-09.png'), '舊圖');
  const files = ['index.html', 'img/d-09.png'].map((f) => ({ as: f, path: path.join(repo, 'docs/km/dist', f) }));
  assert.equal((await run(check, ev('mcp__claude-artifacts__publish_files', { files }))).r.action, 'allow');
  assert.deepEqual(read, [fs.realpathSync(repo)]);
  const copy = path.join(scratch, 'diagram-old.png');
  fs.copyFileSync(files[1].path, copy);
  assert.equal((await run(check, ev('SendUserFile', { file_path: copy }))).r.reason, 'outside-fixed-locations');
});

test('#1688 別的網頁不受影響：內容和圖冊頁不同的 HTML 照常放行', async () => {
  const { repo, scratch } = repoWithAtlas();
  const other = path.join(scratch, 'report.html');
  fs.writeFileSync(other, '<html>報告</html>');
  const { r } = await run(withRepo(repo, ATLAS([])), ev('mcp__claude-artifacts__publish_files', { files: [{ as: 'index.html', path: other }] }));
  assert.equal(r.action, 'allow');
});

// ---------- 入口：tool-gate.mjs ----------
const gate = (event, mapPath) => {
  const { dir, env } = setup();
  const r = spawnSync('node', [path.join(here, 'tool-gate.mjs')], { env: { ...env, SKILL_FLOW_MAP: mapPath }, input: JSON.stringify(event), encoding: 'utf8' });
  return { r, records: readJsonl(decisionLogPath(dir, 's667')) };
};
const tmpMap = (status) => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-667-map-')), 'map.json');
  fs.writeFileSync(f, JSON.stringify({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-02': { status } } }));
  return f;
};

test('tool-gate：位置以外的圖，狀態 block 時結束碼 2，log-only 時 0，兩種都留紀錄', () => {
  const event = { ...ev('SendUserFile', { file_path: '/tmp/diagram-flow.svg' }), cwd: os.tmpdir() };
  const blocked = gate(event, tmpMap('block'));
  assert.equal(blocked.r.status, 2);
  assert.match(blocked.r.stderr, /S1-02/);
  assert.ok(blocked.records.some((x) => x.check === 'S1-02' && x.action === 'block'));
  assert.ok(blocked.records.some((x) => x.check === 'S1-01'));
  const logged = gate(event, tmpMap('log-only'));
  assert.equal(logged.r.status, 0);
  assert.ok(logged.records.some((x) => x.check === 'S1-02' && x.action === 'warn'));
});

test('對照表登記 S1-02，輸出工具表的三種工具都套用它，S1-01 只登記一次', () => {
  assert.equal(REAL_MAP.checks['S1-02'].status, 'block');
  for (const t of REAL_MAP.outputTools.tools.filter((x) => x.kind !== '寫進度表')) assert.ok(t.checks?.includes('S1-02'), t.kind);
  const raw = fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8');
  assert.equal((raw.match(/"S1-01"\s*:/g) ?? []).length, 1);
});

test('說明文件：檢查表有 S1-02 一列', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /\| S1-02（#667，狀態 block）/);
});
