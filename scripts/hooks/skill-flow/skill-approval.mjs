// 第三方 Skill 的核可檢查（#1366）。
// 核可紀錄是 .claude/skill-approvals.json：.claude/skills/ 底下每個資料夾都要分類（own 或 third-party）。
// 第三方每一筆記來源、來源版本、本機改了什麼，以及每個檔的 sha256；檢查時重算，不同就失敗，訊息列出哪個檔。
// 另外檢查「載入時自動執行的指令」與「預先核准的指令」，判斷表在 docs/agents/third-party-skills.md。
// 不連網路、不執行 Skill 裡的任何程式，只讀檔。檔案清單來自 git（追蹤的檔加上未被 .gitignore 排除的新檔）。本機與 CI 看到的檔可能不同（個人的全域忽略設定、還沒提交的新檔只影響本機），差異見 docs/agents/third-party-skills.md。
//
// 用法（repo 根目錄）：
//   node scripts/hooks/skill-flow/skill-approval.mjs            檢查（等同 --check），有問題結束碼 1
//   node scripts/hooks/skill-flow/skill-approval.mjs --update   只印出哪些檔變了，不寫入；有差異時結束碼 1
//   node scripts/hooks/skill-flow/skill-approval.mjs --update <名稱> ...   只更新這幾個 Skill 的逐檔雜湊，先印出改了、多了、少了的檔
//   node scripts/hooks/skill-flow/skill-approval.mjs --installer-hash <名稱>   印出安裝工具（skills）算的 computedHash，用來對 skills-lock.json
// 加 --root <資料夾> 可指到別的 repo 根目錄（測試用，必須是 git 倉庫）。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APPROVALS_FILE = '.claude/skill-approvals.json';
export const SKILLS_DIR = '.claude/skills';
const UPDATE_HINT = '看過差異、確認可以後，執行 npm run skills:approve -- <名稱> 更新核可紀錄（做法見 docs/agents/third-party-skills.md）';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---- 檔案清單（只有這一處走訪） ----

/** 清掉 GIT_ 開頭的環境變數（GIT_DIR、GIT_INDEX_FILE、GIT_WORK_TREE 等），避免 git 動到別的倉庫或索引。 */
export function cleanGitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GIT_')));
}

/** 把 git -z 的輸出切成路徑。不是合法 UTF-8 的檔名放進 invalid（十六進位位元組），不無聲略過。 */
export function splitGitPaths(buf) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const paths = [];
  const invalid = [];
  let start = 0;
  while (start < buf.length) {
    let end = buf.indexOf(0, start);
    if (end < 0) end = buf.length;
    const raw = buf.subarray(start, end);
    start = end + 1;
    if (raw.length === 0) continue;
    try {
      paths.push(decoder.decode(raw));
    } catch {
      invalid.push([...raw].map((b) => b.toString(16).padStart(2, '0')).join(' '));
    }
  }
  return { paths, invalid };
}

/**
 * 列出 .claude/skills/ 底下的檔案，來源是 git：追蹤的檔加上未被 .gitignore 排除的新檔。
 * 被 .gitignore 排除的資料夾與暫存檔不在清單裡；被追蹤的檔，即使符合 .gitignore 也在清單裡。
 * 磁碟上已經不存在的追蹤檔不列入（雜湊比對會報「少了」）。不在 git 倉庫時丟出例外。
 * 回傳 { names: Skill 資料夾名稱, files: { 名稱: 相對路徑[] }, topLevelFiles: 第一層的非資料夾項目, symlinks: 符號連結的路徑,
 *        directories: git 列到卻是資料夾的路徑（git clone 的子倉庫列成結尾有斜線的路徑，gitlink 與 submodule 列成不含斜線的路徑）, invalidNames: 不是合法 UTF-8 的檔名 }。
 */
export function listSkillFiles(root) {
  let out;
  try {
    out = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', SKILLS_DIR], {
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: cleanGitEnv(),
    });
  } catch (error) {
    throw new Error(`用 git 列不出 ${SKILLS_DIR} 的檔案（必須在 git 倉庫內）：${String(error.stderr ?? error.message).trim()}`);
  }
  const prefix = `${SKILLS_DIR}/`;
  const files = {};
  const topLevelFiles = [];
  const symlinks = [];
  const directories = [];
  const { paths, invalid } = splitGitPaths(out);
  for (const p of new Set(paths)) {
    if (!p.startsWith(prefix)) continue;
    const rel = p.slice(prefix.length);
    let st;
    try {
      st = fs.lstatSync(path.join(root, p));
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      directories.push(rel.replace(/\/$/, ''));
      continue;
    }
    if (st.isSymbolicLink()) {
      symlinks.push(rel);
      continue;
    }
    if (!st.isFile()) continue;
    const slash = rel.indexOf('/');
    if (slash < 0) {
      topLevelFiles.push(rel);
      continue;
    }
    (files[rel.slice(0, slash)] ??= []).push(rel.slice(slash + 1));
  }
  const names = Object.keys(files).sort(byCodeUnit);
  for (const n of names) files[n].sort(byCodeUnit);
  return { names, files, topLevelFiles: topLevelFiles.sort(byCodeUnit), symlinks: symlinks.sort(byCodeUnit), directories: directories.sort(byCodeUnit), invalidNames: invalid };
}

const readSkillFile = (root, name, rel) => fs.readFileSync(path.join(root, SKILLS_DIR, name, rel));

/** 一個 Skill 的逐檔雜湊：{ 相對路徑: sha256 }，依路徑排序。 */
export function hashSkillDir(root, name, listing = listSkillFiles(root)) {
  const out = {};
  for (const rel of listing.files[name] ?? []) out[rel] = sha256(readSkillFile(root, name, rel));
  return out;
}

/**
 * 安裝工具（skills 1.12.2，`skills add` 寫進 skills-lock.json 的 computedHash）的算法。
 * files：[{ path, content: Buffer }]。路徑依位元組排序；依序送進 sha256：路徑、NUL、內容位元組長度、NUL、內容。
 * 排除 metadata.json，以及路徑裡有 .git、__pycache__、__pypackages__ 資料夾的檔；內容不含 NUL 位元組且有 CRLF 時，先把 CRLF 換成 LF。
 * 對 #1222 安裝時的 shadcn 22 個檔重算，得到 skills-lock.json 記的雜湊（#1366 查證）。
 */
export function installerTreeHash(files) {
  const SKIP_DIRS = new Set(['.git', '__pycache__', '__pypackages__']);
  const entries = files
    .filter((f) => {
      const parts = f.path.split(/[\\/]/);
      return parts[parts.length - 1] !== 'metadata.json' && !parts.slice(0, -1).some((d) => SKIP_DIRS.has(d));
    })
    .map((f) => {
      let content = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content);
      if (!content.includes(0) && content.includes('\r\n')) content = Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
      return { path: Buffer.from(f.path.split('\\').join('/'), 'utf8'), content };
    })
    .sort((a, b) => Buffer.compare(a.path, b.path));
  const h = createHash('sha256');
  for (const { path: p, content } of entries) {
    h.update(p);
    h.update('\0');
    h.update(String(content.length));
    h.update('\0');
    h.update(content);
  }
  return h.digest('hex');
}

export function installerHashOfSkill(root, name, listing = listSkillFiles(root)) {
  return installerTreeHash((listing.files[name] ?? []).map((rel) => ({ path: rel, content: readSkillFile(root, name, rel) })));
}

// ---- 檔頭與指令的判讀 ----

/** 依空白與逗號切開 allowed-tools，括號內不切。括號沒有配對時回傳 null。引號包住整項時去掉引號。 */
function splitTools(text) {
  const items = [];
  let cur = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (depth < 0) return null;
    if (depth === 0 && (ch === ',' || /\s/.test(ch))) {
      if (cur) items.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (depth !== 0) return null;
  if (cur) items.push(cur);
  return items.map((s) => s.replace(/^(["'])(.*)\1$/s, '$2'));
}

/** 取出檔頭每個頂層鍵的值。回傳 Map<鍵, { inline, block: string[] }>；沒有檔頭或沒有結尾時回傳 null。 */
function readFrontmatter(lines) {
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return null;
  const keys = new Map();
  let cur = null;
  for (const line of lines.slice(1, end)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (m) {
      cur = { inline: m[2].trim(), block: [] };
      keys.set(m[1], cur);
    } else if (cur) cur.block.push(line.trim());
  }
  return keys;
}

// 預先核准只列「可以的寫法」，其餘一律算（#1366 第 2 輪）。判斷表在 docs/agents/third-party-skills.md，每一列有一個編號與測試。
/** 可以的非 shell 工具：不執行指令。 */
export const SAFE_TOOLS = new Set(['Read', 'Grep', 'Glob', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'Skill', 'Task', 'TodoWrite', 'AskUserQuestion']);
/**
 * `antd` 可以的子指令：只讀本機資料、掃描專案，或讀本機的 npm 設定，不寫檔、不改設定。
 * 排除 migrate（說明寫 optional auto-fix；6.7.0 的程式碼查不到會改檔，先列出由人決定）、setup（寫設定）、upgrade、bug、bug-cli、mcp。
 * antd 6.7.0 每次執行另有每日一次的版本檢查（讀 npm registry 的最新版本號，不下載、不執行），不影響這個判斷。
 */
export const ANTD_SAFE_SUBCOMMANDS = new Set(['info', 'doc', 'demo', 'token', 'semantic', 'design.md', 'list', 'changelog', 'usage', 'lint', 'doctor', 'env']);
const NAME = /^[A-Za-z0-9._-]+$/;
const WHICH_NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;

/**
 * 可以的 Bash 寫法只有兩種（#1366 第 3 輪縮小）：antd 的唯讀子指令，與 which 加一個字面名稱（第一個字元不是 -）。
 * npm run、npx --no-install、git 都不在其中：目前沒有 Skill 使用，要用時逐條列在核可紀錄並寫原因。
 */
function classifyBashPattern(raw) {
  let p = raw.trim();
  if (p === '') return '空的 Bash 規則，等於預先核准任意指令';
  let glued = false;
  if (/(\s|:)\*$/.test(p)) p = p.replace(/(\s|:)\*$/, '').trim();
  else if (p.endsWith('*')) {
    glued = true;
    p = p.slice(0, -1);
  }
  if (/[^A-Za-z0-9._/:@,+\s-]/.test(p)) return '含 shell 特殊字元、變數設定或萬用字元，看不懂';
  const words = p.split(/\s+/).filter(Boolean);
  if (words.length === 0) return '指令名稱看不懂';
  if (!NAME.test(words[0])) return '第一個字看不懂';
  if (glued && words.length === 1) return '第一個字後面直接接萬用字元，不是完整的字';
  switch (words[0]) {
    case 'antd':
      return words.length >= 2 && ANTD_SAFE_SUBCOMMANDS.has(words[1]) ? null : `antd ${words[1] ?? ''}`.trim() + ' 不在可以的子指令清單';
    case 'which':
      return words.length === 2 && !glued && WHICH_NAME.test(words[1]) ? null : 'which 後面必須是一個字面的指令名稱，第一個字元不能是 -';
    default:
      return `${words[0]} 不在可以的寫法清單`;
  }
}

/**
 * 判斷一項 allowed-tools。回傳 null 代表是可以的寫法，回傳字串是原因（其餘一律算）。
 * 可以的寫法：SAFE_TOOLS 裡的工具；Bash 加上 antd 的唯讀子指令或 which 加一個字面名稱（見 classifyBashPattern）。
 */
export function classifyAllowedTool(entry) {
  const m = /^([A-Za-z0-9_.:-]+)(?:\(([\s\S]*)\))?$/.exec(entry.trim());
  if (!m) return '寫法看不懂';
  const [, tool, raw] = m;
  if (SAFE_TOOLS.has(tool)) return null;
  if (tool !== 'Bash') return `${tool} 不在可以的工具清單`;
  if (raw === undefined) return '預先核准任意 Bash 指令';
  return classifyBashPattern(raw);
}

/**
 * 掃一份 SKILL.md。回傳 [{ kind, text, reason }]：
 * - auto-run：載入時自動執行的指令。依官方文件（https://code.claude.com/docs/en/skills，「Advanced patterns」底下的「Inject dynamic context」一節）：
 *   `!` 加反引號的寫法只在 `!` 位於行首或緊接在空白後面時才會執行，`KEY=!`cmd`` 這類不執行；多行寫法是以 ```! 開頭的區塊。
 *   另外把 ~~~ 開頭的 `!` 區塊也算（官方沒有寫，收斂規則）。檔頭的 hooks 也算。
 * - pre-approved：檔頭 allowed-tools 裡，classifyAllowedTool 判成不是「可以的寫法」的項目。
 * 檔頭讀不出來時回傳一筆 pre-approved，原因寫看不懂（收斂規則）。
 */
export function inspectSkillMd(source) {
  const lines = String(source).replace(/\r\n/g, '\n').split('\n');
  const findings = [];
  for (const line of lines) {
    if (/(^|\s)!`/.test(line) || /^\s*(```|~~~)\s*!/.test(line)) {
      findings.push({ kind: 'auto-run', text: line.trim().slice(0, 200), reason: '載入時自動執行的指令' });
    }
  }
  const fm = readFrontmatter(lines);
  if (!fm) {
    findings.push({ kind: 'pre-approved', text: '(檔頭)', reason: '沒有檔頭或檔頭沒有結尾，看不懂，當成有預先核准的指令' });
    return findings;
  }
  if (fm.has('hooks')) findings.push({ kind: 'auto-run', text: 'hooks:', reason: '檔頭的 hooks 會在載入後執行指令' });
  for (const key of ['allowed-tools', 'allowed_tools']) {
    const v = fm.get(key);
    if (!v) continue;
    let inline = v.inline;
    if (/^[|>][+-]?$/.test(inline)) inline = '';
    if (inline.startsWith('[') && inline.endsWith(']')) inline = inline.slice(1, -1);
    const pieces = [inline, ...v.block.map((b) => b.replace(/^-\s*/, ''))].filter(Boolean);
    for (const piece of pieces) {
      const items = splitTools(piece);
      if (!items) {
        findings.push({ kind: 'pre-approved', text: piece, reason: '括號沒有配對，看不懂' });
        continue;
      }
      for (const item of items) {
        const reason = classifyAllowedTool(item);
        if (reason) findings.push({ kind: 'pre-approved', text: item, reason });
      }
    }
  }
  return findings;
}

// ---- 檢查 ----

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const listNames = (names) => names.join('、');

function diffFiles(recorded, actual) {
  const changed = [];
  const added = [];
  const removed = [];
  for (const [f, h] of Object.entries(actual)) {
    if (!(f in recorded)) added.push(f);
    else if (recorded[f] !== h) changed.push(f);
  }
  for (const f of Object.keys(recorded)) if (!(f in actual)) removed.push(f);
  return { changed, added, removed };
}

/**
 * 檢查 root（git 倉庫根目錄）底下 .claude/skills/ 的每個 Skill 資料夾。回傳 { problems: string[] }，空陣列代表通過。
 * approvals：核可紀錄（已解析的 JSON）。
 */
export function checkSkills({ root, approvals }) {
  const problems = [];
  if (!approvals || approvals.version !== 1 || typeof approvals.skills !== 'object' || approvals.skills === null) {
    return { problems: [`${APPROVALS_FILE}：格式不對，必須有 version: 1 與 skills 物件`] };
  }
  const listing = listSkillFiles(root);
  for (const s of listing.symlinks) {
    problems.push(`${SKILLS_DIR}/${s}：符號連結。Skill 必須用複製安裝（不用符號連結）：連到外面的內容，核可紀錄比對不到`);
  }
  for (const d of listing.directories) {
    problems.push(`${SKILLS_DIR}/${d}：是資料夾（子倉庫或 submodule），git 只記一個指標，裡面的檔案核可紀錄比對不到。Skill 必須用複製安裝：把檔案直接放進這個 repo，不用 git clone 或 submodule`);
  }
  for (const hex of listing.invalidNames) {
    problems.push(`${SKILLS_DIR} 裡有檔名不是合法 UTF-8（位元組 ${hex}），檢查程式不能無聲略過。改掉檔名`);
  }
  for (const f of listing.topLevelFiles) {
    problems.push(`${SKILLS_DIR}/${f}：第一層只能放 Skill 資料夾，這個檔不認得。移到 Skill 資料夾內，或刪除`);
  }
  for (const name of listing.names) {
    if (!(name in approvals.skills)) problems.push(`${name}：沒有分類。到 ${APPROVALS_FILE} 的 skills 加一筆，origin 填 own 或 third-party，並在 basis 寫判斷的依據（分不出來的當 third-party）`);
  }
  for (const [name, entry] of Object.entries(approvals.skills)) {
    if (!listing.names.includes(name)) {
      problems.push(`${name}：核可紀錄有，但 ${SKILLS_DIR}/${name} 不存在（或被 .gitignore 排除）。資料夾被刪掉就要同時從 ${APPROVALS_FILE} 移除這一筆`);
      continue;
    }
    if (!entry || !['own', 'third-party'].includes(entry.origin)) {
      problems.push(`${name}：origin 必須是 own 或 third-party`);
      continue;
    }
    if (!nonEmpty(entry.basis)) problems.push(`${name}：basis 必須寫分類的依據`);
    if (entry.origin === 'third-party') {
      for (const f of ['source', 'sourceVersion', 'localChanges']) {
        if (!nonEmpty(entry[f])) problems.push(`${name}：第三方的 ${f} 必須填寫（沒有就寫「無」或「不明」並說明查過什麼）`);
      }
      if (typeof entry.files !== 'object' || entry.files === null || Array.isArray(entry.files)) problems.push(`${name}：第三方必須有 files（逐檔雜湊）`);
      else {
        const { changed, added, removed } = diffFiles(entry.files, hashSkillDir(root, name, listing));
        if (changed.length + added.length + removed.length > 0) {
          const parts = [];
          if (changed.length) parts.push(`改了：${listNames(changed)}`);
          if (added.length) parts.push(`多了：${listNames(added)}`);
          if (removed.length) parts.push(`少了：${listNames(removed)}`);
          problems.push(`${name}：檔案和核可的內容不同。${parts.join('；')}。${UPDATE_HINT}`);
        }
      }
    }
    // 自己寫的也掃：分類不能當成逃過指令檢查的出口。
    const findings = (listing.files[name] ?? []).includes('SKILL.md') ? inspectSkillMd(readSkillFile(root, name, 'SKILL.md').toString('utf8')) : [];
    if (entry.commands !== undefined && !Array.isArray(entry.commands)) {
      problems.push(`${name}：commands 必須是陣列`);
      continue;
    }
    const listed = entry.commands ?? [];
    for (const c of listed) {
      if (!c || !['auto-run', 'pre-approved'].includes(c.kind) || !nonEmpty(c.text)) problems.push(`${name}：commands 有一筆格式不對（必須有 kind 與 text）`);
      else if (!nonEmpty(c.reason)) problems.push(`${name}：commands 的「${c.text}」沒有 reason，必須寫為什麼需要它`);
    }
    for (const f of findings) {
      if (!listed.some((c) => c?.kind === f.kind && c.text === f.text)) {
        const label = f.kind === 'auto-run' ? '載入時自動執行的指令' : '預先核准的指令，不在可以的寫法清單';
        problems.push(`${name}：SKILL.md 有${label}「${f.text}」（${f.reason}）。確實需要時逐條列在核可紀錄的 commands（kind: ${f.kind}、text、reason）；不需要就從 SKILL.md 拿掉`);
      }
    }
    for (const c of listed) {
      if (c && ['auto-run', 'pre-approved'].includes(c.kind) && nonEmpty(c.text) && !findings.some((f) => f.kind === c.kind && f.text === c.text)) {
        problems.push(`${name}：commands 列的「${c.text}」已不存在於 SKILL.md。從核可紀錄移除這一筆`);
      }
    }
  }
  return { problems };
}

/**
 * 重算第三方 Skill 的逐檔雜湊。names 不給時處理每個第三方，給了就只處理那幾個（不是第三方或不在紀錄時丟出例外）。
 * 回傳 { approvals, changes }：changes 是「<名稱>/<檔>：改了|多了|少了」。只更新 files；分類、來源、commands 要人寫。
 * 資料夾不存在的第三方保留原樣（由檢查報錯）。
 */
export function updateApprovals({ root, approvals, names }) {
  const next = structuredClone(approvals);
  const listing = listSkillFiles(root);
  const targets = names ?? Object.keys(next.skills ?? {}).filter((n) => next.skills[n]?.origin === 'third-party');
  const changes = [];
  for (const name of targets) {
    const entry = next.skills?.[name];
    if (!entry) throw new Error(`核可紀錄沒有「${name}」。先在 ${APPROVALS_FILE} 加一筆（origin、basis、來源）再更新`);
    if (entry.origin !== 'third-party') throw new Error(`「${name}」不是第三方，不記逐檔雜湊`);
    if (!listing.names.includes(name)) continue;
    const actual = hashSkillDir(root, name, listing);
    const { changed, added, removed } = diffFiles(entry.files ?? {}, actual);
    for (const f of changed) changes.push(`${name}/${f}：改了`);
    for (const f of added) changes.push(`${name}/${f}：多了`);
    for (const f of removed) changes.push(`${name}/${f}：少了`);
    entry.files = actual;
  }
  next.skills = Object.fromEntries(Object.entries(next.skills ?? {}).sort(([a], [b]) => byCodeUnit(a, b)));
  return { approvals: next, changes };
}

// ---- 命令列 ----

function readApprovals(root) {
  const file = path.join(root, APPROVALS_FILE);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`讀不到 ${APPROVALS_FILE}：${error.message}`);
  }
}

export function main(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const args = [...argv];
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const rootIdx = args.indexOf('--root');
  if (rootIdx >= 0) {
    root = path.resolve(args[rootIdx + 1] ?? '');
    args.splice(rootIdx, 2);
  }
  const out = (s) => stdout.write(`${s}\n`);
  try {
    if (args.includes('--installer-hash')) {
      const name = args[args.indexOf('--installer-hash') + 1];
      const listing = listSkillFiles(root);
      if (!listing.names.includes(name)) throw new Error(`${SKILLS_DIR}/${name} 不存在`);
      out(installerHashOfSkill(root, name, listing));
      return 0;
    }
    const approvals = readApprovals(root);
    if (args.includes('--update')) {
      const names = args.filter((a) => !a.startsWith('--'));
      if (names.length === 0) {
        const { changes } = updateApprovals({ root, approvals });
        if (changes.length === 0) {
          out('沒有檔案變動：第三方 Skill 的逐檔雜湊和核可紀錄相同。');
          return 0;
        }
        out(`有 ${changes.length} 個檔和核可紀錄不同（沒有寫入）：`);
        for (const c of changes) out(`  ${c}`);
        out('看過差異後，用 npm run skills:approve -- <名稱> 更新那幾個 Skill。');
        return 1;
      }
      const { approvals: next, changes } = updateApprovals({ root, approvals, names });
      if (changes.length === 0) out(`沒有檔案變動：${names.join('、')} 的逐檔雜湊和核可紀錄相同。`);
      else {
        out(`更新 ${names.join('、')}，${changes.length} 個檔有變動：`);
        for (const c of changes) out(`  ${c}`);
        out('請確認 localChanges 與 sourceVersion 也跟著更新，再看一次 git diff。');
      }
      fs.writeFileSync(path.join(root, APPROVALS_FILE), `${JSON.stringify(next, null, 2)}\n`);
      // 結束碼只看這次更新的 Skill；其他 Skill 還沒更新的問題照樣印出，但不讓這一次更新失敗。
      const { problems } = checkSkills({ root, approvals: next });
      const mine = problems.filter((p) => names.some((n) => p.startsWith(`${n}：`)));
      for (const p of mine) out(`::error::${p}`);
      for (const p of problems.filter((x) => !mine.includes(x))) out(`注意（不是這次更新的 Skill）：${p}`);
      return mine.length ? 1 : 0;
    }
    const { problems } = checkSkills({ root, approvals });
    for (const p of problems) out(`::error::${p}`);
    if (problems.length === 0) out(`Skill 核可檢查通過：${Object.keys(approvals.skills).length} 個資料夾都有分類，第三方內容和核可紀錄相同。`);
    return problems.length ? 1 : 0;
  } catch (error) {
    stderr.write(`Skill 核可檢查自己出錯：${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
