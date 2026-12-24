// 第三方 Skill 的核可檢查（#1366）。
// 核可紀錄是 .claude/skill-approvals.json：.claude/skills/ 底下每個資料夾都要分類（own 或 third-party）。
// 第三方每一筆記來源、來源版本、本機改了什麼，以及每個檔的 sha256；檢查時重算，不同就失敗，訊息列出哪個檔。
// 另外檢查「載入時自動執行的指令」與「預先核准會下載並執行網路程式的指令」，判斷表在 docs/agents/third-party-skills.md。
// 不連網路、不執行任何 Skill 裡的程式、只讀檔。
//
// 用法（repo 根目錄）：
//   node scripts/hooks/skill-flow/skill-approval.mjs            檢查（等同 --check），有問題結束碼 1
//   node scripts/hooks/skill-flow/skill-approval.mjs --update   重算第三方的逐檔雜湊，印出哪些檔變了；分類與指令仍要人寫
//   node scripts/hooks/skill-flow/skill-approval.mjs --installer-hash <名稱>   印出安裝工具（skills）算的 computedHash，用來對 skills-lock.json
// 加 --root <資料夾> 可指到別的 repo 根目錄（測試用）。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APPROVALS_FILE = '.claude/skill-approvals.json';
export const SKILLS_DIR = '.claude/skills';
const IGNORED_FILES = new Set(['.DS_Store']);
const UPDATE_HINT = '看過差異、確認可以後，執行 npm run skills:approve 更新核可紀錄（做法見 docs/agents/third-party-skills.md）';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// ---- 逐檔雜湊 ----

/** 資料夾內每個檔的 sha256。鍵是相對路徑（用 /），依路徑排序。符號連結雜湊連結目標的文字。 */
export function hashSkillDir(dir) {
  const out = {};
  const walk = (d, prefix) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (IGNORED_FILES.has(e.name) && !e.isDirectory()) continue;
      const full = path.join(d, e.name);
      const rel = prefix + e.name;
      if (e.isSymbolicLink()) out[rel] = sha256(Buffer.from(`symlink:${fs.readlinkSync(full)}`));
      else if (e.isDirectory()) walk(full, `${rel}/`);
      else if (e.isFile()) out[rel] = sha256(fs.readFileSync(full));
    }
  };
  walk(dir, '');
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * 安裝工具（skills 1.12.2，`skills add` 寫進 skills-lock.json 的 computedHash）的算法。
 * files：[{ path, content: Buffer }]。路徑依位元組排序；依序送進 sha256：路徑、NUL、內容位元組長度、NUL、內容。
 * 排除 metadata.json；內容不含 NUL 位元組且有 CRLF 時，先把 CRLF 換成 LF。
 * 對 #1222 安裝時的 shadcn 22 個檔重算，得到 skills-lock.json 記的雜湊（#1366 查證）。
 */
export function installerTreeHash(files) {
  const entries = files
    .filter((f) => path.posix.basename(f.path) !== 'metadata.json')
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

function installerHashOfDir(dir) {
  const files = [];
  const walk = (d, prefix) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (['.git', '__pycache__', '__pypackages__'].includes(e.name)) continue;
        walk(path.join(d, e.name), `${prefix}${e.name}/`);
      } else if (e.isFile()) files.push({ path: prefix + e.name, content: fs.readFileSync(path.join(d, e.name)) });
    }
  };
  walk(dir, '');
  return installerTreeHash(files);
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

const NO_NETWORK_RUNNER_FLAGS = ['--no-install', '--no'];
const DOWNLOAD_COMMANDS = new Set(['bunx', 'pnpx', 'uvx', 'curl', 'wget', 'iwr', 'irm', 'iex', 'invoke-webrequest', 'invoke-expression']);
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'eval', 'exec', 'source', '.', 'env', 'sudo', 'xargs', 'node', 'deno', 'bun', 'python', 'python3', 'ruby', 'perl', 'php', 'pwsh', 'powershell', 'osascript']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'pip', 'pip3', 'pipx', 'uv', 'cargo', 'go', 'gem', 'brew']);
const SAFE_PACKAGE_SUBCOMMANDS = new Set(['run', 'run-script', 'test', 'ls', 'list']);

/**
 * 判斷一項 allowed-tools。回傳 null 代表不算（沒有預先核准會下載並執行網路程式的指令），回傳字串是原因。
 * 規則收斂：看不懂的寫法一律算。判斷表在 docs/agents/third-party-skills.md。
 */
export function classifyAllowedTool(entry) {
  const m = /^([A-Za-z0-9_.:-]+)(?:\(([\s\S]*)\))?$/.exec(entry.trim());
  if (!m) return '寫法看不懂';
  const [, tool, rawPattern] = m;
  if (!['Bash', 'Shell', 'PowerShell'].includes(tool)) return null;
  if (rawPattern === undefined) return `預先核准任意 ${tool} 指令`;
  const pattern = rawPattern.trim().replace(/:\*$/, '').replace(/\s*\*$/, '').trim();
  if (pattern === '') return `預先核准任意 ${tool} 指令`;
  if (/[|;&<>`$(){}\\\n"'!]/.test(pattern)) return '含 shell 控制字元，看不懂';
  const words = pattern.split(/\s+/);
  if (!/^[A-Za-z0-9._/~-]+$/.test(words[0])) return '指令名稱看不懂（含萬用字元或變數設定）';
  const name = path.posix.basename(words[0]).toLowerCase();
  if (name === 'npx') {
    return words.some((w) => NO_NETWORK_RUNNER_FLAGS.includes(w)) ? null : 'npx 會從網路下載套件並執行（沒有 --no-install）';
  }
  if (DOWNLOAD_COMMANDS.has(name)) return `${name} 會下載或執行網路上的程式`;
  if (INTERPRETERS.has(name)) return `${name} 能執行任意程式`;
  if (PACKAGE_MANAGERS.has(name)) {
    const sub = words[1];
    if (sub && SAFE_PACKAGE_SUBCOMMANDS.has(sub)) return null;
    return `${name} ${sub ?? ''}`.trim() + ' 會下載套件或執行任意程式';
  }
  return null;
}

/**
 * 掃一份 SKILL.md。回傳 [{ kind, text, reason }]：
 * - auto-run：載入時自動執行的指令（本文的 !` 寫法、``` 加 ! 的區塊，檔頭的 hooks）。
 * - pre-approved：檔頭 allowed-tools 裡，classifyAllowedTool 判成會下載並執行網路程式的項目。
 * 檔頭讀不出來時回傳一筆 pre-approved，原因寫看不懂（收斂規則）。
 */
export function inspectSkillMd(source) {
  const lines = String(source).replace(/\r\n/g, '\n').split('\n');
  const findings = [];
  for (const line of lines) {
    if (line.includes('!`') || /^\s*(```|~~~)\s*!/.test(line)) {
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

function skillDirsOf(skillsDir) {
  if (!fs.existsSync(skillsDir)) return [];
  return fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/**
 * 檢查 skillsDir 底下每個 Skill 資料夾。回傳 { problems: string[] }，空陣列代表通過。
 * approvals：核可紀錄（已解析的 JSON）。
 */
export function checkSkills({ skillsDir, approvals }) {
  const problems = [];
  if (!approvals || approvals.version !== 1 || typeof approvals.skills !== 'object' || approvals.skills === null) {
    return { problems: [`${APPROVALS_FILE}：格式不對，必須有 version: 1 與 skills 物件`] };
  }
  const dirs = skillDirsOf(skillsDir);
  for (const name of dirs) {
    if (!(name in approvals.skills)) problems.push(`${name}：沒有分類。到 ${APPROVALS_FILE} 的 skills 加一筆，origin 填 own 或 third-party，並在 basis 寫判斷的依據（分不出來的當 third-party）`);
  }
  for (const [name, entry] of Object.entries(approvals.skills)) {
    const dir = path.join(skillsDir, name);
    if (!dirs.includes(name)) {
      problems.push(`${name}：核可紀錄有，但 ${SKILLS_DIR}/${name} 不存在。資料夾被刪掉就要同時從 ${APPROVALS_FILE} 移除這一筆`);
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
      if (typeof entry.files !== 'object' || entry.files === null) problems.push(`${name}：第三方必須有 files（逐檔雜湊）`);
      else {
        const { changed, added, removed } = diffFiles(entry.files, hashSkillDir(dir));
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
    const skillMdPath = path.join(dir, 'SKILL.md');
    const findings = fs.existsSync(skillMdPath) ? inspectSkillMd(fs.readFileSync(skillMdPath, 'utf8')) : [];
    const listed = Array.isArray(entry.commands) ? entry.commands : [];
    for (const c of listed) {
      if (!c || !['auto-run', 'pre-approved'].includes(c.kind) || !nonEmpty(c.text)) problems.push(`${name}：commands 有一筆格式不對（必須有 kind 與 text）`);
      else if (!nonEmpty(c.reason)) problems.push(`${name}：commands 的「${c.text}」沒有 reason，必須寫為什麼需要它`);
    }
    for (const f of findings) {
      if (!listed.some((c) => c?.kind === f.kind && c.text === f.text)) {
        const label = f.kind === 'auto-run' ? '載入時自動執行的指令' : '預先核准會下載並執行網路程式的指令';
        problems.push(`${name}：SKILL.md 有${label}「${f.text}」（${f.reason}）。確實需要時逐條列在核可紀錄的 commands（kind: ${f.kind}、text、reason）；不需要就從 SKILL.md 拿掉`);
      }
    }
    for (const c of listed) {
      if (c && ['auto-run', 'pre-approved'].includes(c.kind) && !findings.some((f) => f.kind === c.kind && f.text === c.text)) {
        problems.push(`${name}：commands 列的「${c.text}」已不存在於 SKILL.md。從核可紀錄移除這一筆`);
      }
    }
  }
  return { problems };
}

/**
 * 重算每個第三方 Skill 的逐檔雜湊。回傳 { approvals, changes }：changes 是「<名稱>/<檔>：改了|多了|少了」。
 * 只更新 files；分類、來源、commands 要人寫。資料夾不存在的第三方保留原樣（由檢查報錯）。
 */
export function updateApprovals({ skillsDir, approvals }) {
  const next = structuredClone(approvals);
  const changes = [];
  for (const [name, entry] of Object.entries(next.skills ?? {})) {
    if (entry?.origin !== 'third-party') continue;
    const dir = path.join(skillsDir, name);
    if (!fs.existsSync(dir)) continue;
    const actual = hashSkillDir(dir);
    const { changed, added, removed } = diffFiles(entry.files ?? {}, actual);
    for (const f of changed) changes.push(`${name}/${f}：改了`);
    for (const f of added) changes.push(`${name}/${f}：多了`);
    for (const f of removed) changes.push(`${name}/${f}：少了`);
    entry.files = actual;
  }
  next.skills = Object.fromEntries(Object.entries(next.skills ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));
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
  const rootIdx = argv.indexOf('--root');
  const root = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const skillsDir = path.join(root, SKILLS_DIR);
  const out = (s) => stdout.write(`${s}\n`);
  try {
    if (argv.includes('--installer-hash')) {
      const name = argv[argv.indexOf('--installer-hash') + 1];
      out(installerHashOfDir(path.join(skillsDir, name)));
      return 0;
    }
    const approvals = readApprovals(root);
    if (argv.includes('--update')) {
      const { approvals: next, changes } = updateApprovals({ skillsDir, approvals });
      fs.writeFileSync(path.join(root, APPROVALS_FILE), `${JSON.stringify(next, null, 2)}\n`);
      if (changes.length === 0) out('沒有檔案變動：第三方 Skill 的逐檔雜湊和核可紀錄相同。');
      else {
        out(`核可紀錄已更新，${changes.length} 個檔有變動：`);
        for (const c of changes) out(`  ${c}`);
        out('請確認 localChanges 與 sourceVersion 也跟著更新，再看一次 git diff。');
      }
      const { problems } = checkSkills({ skillsDir, approvals: next });
      for (const p of problems) out(`::error::${p}`);
      return problems.length ? 1 : 0;
    }
    const { problems } = checkSkills({ skillsDir, approvals });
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
