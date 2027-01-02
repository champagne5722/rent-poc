// 量測：拿凍結的 PR 與票重跑比對，算誤報與漏報。輸入與人工標註在 scripts/ci/fixtures/decision-door/。
//
//   npm run decisions:bench              印出逐筆表與合計
//   npm run decisions:bench -- --write   同時改寫 docs/decisions/bench-result.json（改線索的 PR 一起交）
//   node scripts/ci/decision-door-bench.mjs --freeze pr 1711 tune
//   node scripts/ci/decision-door-bench.mjs --freeze issue 1786 holdout   凍結一筆輸入（要有 gh 與完整的 git 紀錄）
//
// 對照表的內容用凍結的那一版，線索用現在的那一版：表更新不影響結果，改線索才會。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addedLines, compareAdded, compareIssue, DIFF, isProduct, REGISTER, REPOSITORY, TRANSITION } from './decision-door.mjs';

const ROOT = new URL('../../', import.meta.url);
const CASES = new URL('scripts/ci/fixtures/decision-door/', ROOT);
export const RESULT = 'docs/decisions/bench-result.json';
const readJson = (url) => JSON.parse(fs.readFileSync(url, 'utf8'));

export function frozenRegister() {
  const frozen = readJson(new URL('register.json', CASES));
  const triggers = new Map(readJson(new URL(REGISTER, ROOT)).items.map((item) => [item.id, item.triggers]));
  return { ...frozen, items: frozen.items.map((item) => ({ ...item, triggers: triggers.get(item.id) })) };
}

/** 標註（labels、uncertain）另放一檔，讓標註的人看不到彼此與程式的輸出。 */
export function loadCases() {
  const labels = readJson(new URL('labels.json', CASES));
  return fs
    .readdirSync(CASES)
    .filter((name) => /^(pr|issue|commit|made)-/.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((name) => {
      const id = name.replace('.json', '');
      return { id, ...readJson(new URL(name, CASES)), labels: [], uncertain: [], ...labels.cases[id] };
    });
}

export function judge(entry, register) {
  const { conflicts } = entry.kind === 'issue'
    ? compareIssue({ register, title: entry.title, body: entry.body, number: entry.number })
    : compareAdded({ register, added: entry.added.map((file) => ({ ...file, lines: file.lines.map(([no, text]) => ({ no, text })) })), issue: entry.handoff_issue });
  return conflicts;
}

/** 把 dev 某一版的全部產品檔當成一次新增來跑。回傳 { at, sentence, ids }，同一句合成一筆。 */
export function scanTree(commit, register = frozenRegister()) {
  const empty = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; // git 的空目錄
  const paths = ['src', 'db', 'docs/adr', 'docs/manual', 'GLOSSARY.md', 'PRODUCT.md', 'DESIGN.md'];
  const diff = execFileSync('git', [...DIFF, empty, commit, '--', ...paths], { cwd: fileURLToPath(ROOT), encoding: 'utf8', maxBuffer: 1 << 30 });
  const added = addedLines(diff).map((entry) => ({ ...entry, transitional: entry.file.endsWith('.md') && entry.lines.some(({ text }) => text.includes(TRANSITION)) }));
  const found = new Map();
  for (const { item, at, sentence } of compareAdded({ register, added }).conflicts) {
    const key = `${at}\n${sentence}`;
    found.set(key, { at, sentence, ids: [...(found.get(key)?.ids ?? []), item.id] });
  }
  return [...found.values()];
}

export function measure(cases = loadCases(), register = frozenRegister()) {
  const { handling = {} } = readJson(new URL('labels.json', CASES));
  const rows = [];
  for (const entry of cases) {
    const conflicts = judge(entry, register);
    const hits = new Set(conflicts.map(({ item }) => item.id));
    const should = new Set(entry.labels.filter(({ verdict }) => verdict === '衝突').map(({ id }) => id));
    const unsure = new Set(entry.uncertain.map(({ id }) => id));
    for (const id of [...new Set([...hits, ...should, ...unsure])].sort()) {
      const result = unsure.has(id) ? '不確定' : hits.has(id) && should.has(id) ? '對' : hits.has(id) ? '誤報' : '漏報';
      const label = unsure.has(id) ? '不一致' : (entry.labels.find((one) => one.id === id)?.verdict ?? '無關');
      const first = conflicts.find(({ item }) => item.id === id);
      rows.push({ group: entry.group, case: entry.id, id, program: hits.has(id) ? '衝突' : '沒中', label, result, ...(first ? { at: first.at, sentence: first.sentence.slice(0, 80) } : {}), ...(['誤報', '漏報'].includes(result) ? { handling: handling[`${entry.id} ${id}`] ?? '' } : {}) });
    }
  }
  const totals = {};
  for (const group of ['tune', 'holdout']) {
    const count = (result) => rows.filter((row) => row.group === group && row.result === result).length;
    totals[group] = {
      cases: cases.filter((entry) => entry.group === group).length,
      hit: rows.filter((row) => row.group === group && row.program === '衝突').length,
      right: count('對'),
      false_alarm: count('誤報'),
      missed: count('漏報'),
      uncertain: count('不確定'),
    };
  }
  return { totals, rows };
}

/** repo 是公開的：本文開頭「誰要求的」那兩行有人名，不凍結。 */
export const withoutRequester = (body) => body.replace(/^(<!-- claude-projects-attribution:.*?-->\s*)?(_Requested by .*_\s*)?/, '');

function freeze(kind, name, group) {
  const git = (...args) => execFileSync('git', args, { cwd: fileURLToPath(ROOT), encoding: 'utf8', maxBuffer: 1 << 29 }).trim();
  const github = (path) => JSON.parse(execFileSync('gh', ['api', `repos/${REPOSITORY}/${path}`], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  let out;
  if (kind === 'issue') {
    const { number, title, body, created_at } = github(`issues/${name}`);
    out = { kind, number, group, created_at, title, body };
  } else {
    const pull = kind === 'pr' ? github(`pulls/${name}`) : null;
    if (pull && !pull.merged) throw new Error(`PR ${name} 還沒合併`);
    const commit = pull ? pull.merge_commit_sha : name;
    // 合併 commit 的第二個上層是 PR 的最後一版；壓成一個 commit 併入的只有一個上層，那個 commit 本身就是。
    const second = pull && git('rev-list', '--parents', '-n', '1', commit).split(' ')[2];
    const head = second ?? git('rev-parse', commit);
    const base = git('merge-base', `${commit}^1`, head);
    const added = addedLines(execFileSync('git', [...DIFF, base, head], { cwd: fileURLToPath(ROOT), encoding: 'utf8', maxBuffer: 1 << 29 }))
      .filter(({ file }) => isProduct(file))
      .map(({ file, isNew, lines }) => ({
        file,
        isNew,
        transitional: file.endsWith('.md') && git('show', `${head}:${file}`).includes(TRANSITION),
        lines: lines.filter(({ text }) => text.trim()).map(({ no, text }) => [no, text]),
      }));
    const title = pull?.title ?? git('log', '-1', '--format=%s', head);
    out = {
      kind, number: pull?.number ?? null, group, merged_at: pull?.merged_at, range: { base, head }, title,
      body: withoutRequester(pull?.body ?? ''), handoff_issue: Number(/#(\d+)/.exec(title)?.[1]) || null, added,
    };
  }
  const id = `${kind}-${kind === 'commit' ? name.slice(0, 8) : name}`;
  // 新增的行一行一個，其他欄位照一般縮排，diff 才看得懂。
  const text = JSON.stringify(out, null, 1).replace(/\[\n\s+(\d+),\n\s+("(?:\\.|[^"\\])*")\n\s+\]/g, '[$1, $2]');
  fs.writeFileSync(new URL(`${id}.json`, CASES), `${text}\n`);
  console.log(`${id}：${out.added ? `${out.added.length} 個檔` : '票'}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === '--freeze') freeze(...rest);
  else {
    const result = measure();
    for (const row of result.rows) console.log([row.group, row.case, row.id, `程式：${row.program}`, `標註：${row.label}`, row.result, row.at ?? '', row.sentence ?? '', row.handling ?? ''].join('｜'));
    for (const [group, total] of Object.entries(result.totals)) {
      console.log(`${group === 'tune' ? '調整組' : '保留組'}：${total.cases} 件，命中 ${total.hit}、對 ${total.right}、誤報 ${total.false_alarm}、漏報 ${total.missed}、不確定 ${total.uncertain}`);
    }
    if (mode === '--write') {
      const { annotators, note } = readJson(new URL('labels.json', CASES));
      fs.writeFileSync(new URL(RESULT, ROOT), `${JSON.stringify({ annotators, note, ...result }, null, 1)}\n`);
    }
  }
}
