// 改到的檔，哪些 node 測試（scripts 下的 *.test.mjs）會匯入它或讀到它（#1006）。
// 為什麼：改 scripts、工作習慣環境（skill-map.json、README、.claude、docs/agents、AGENTS.md）的檔時，
// 沒有 CI 的 test-related 可用；跑整組 node 測試超過 60 秒，所以只跑會碰到改動檔的那幾個。
// 判斷方式：靜態的相對匯入加上原始碼裡提到路徑或檔名。寧可多選，不漏選。
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
const EXTS = ['', '.mjs', '.js', '.ts', '.json'];

// 列舉資料夾內容的呼叫。只有這類程式讀得到「資料夾裡任何一個檔」，所以資料夾的路徑只在它旁邊出現時才算
const LISTS_DIR = /\b(readdir|readdirSync|opendir|globSync|glob|listFiles|walk)\b|ls-files/;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 字串常值：引號之間沒有空白。說明文字與註解裡提到檔名（句子有空白）不算
const LITERAL = /['"`]([^'"`\s]+)['"`]/g;
// 常值是這個路徑，或它的尾段（'skill-map.json'、'hooks/x.json'），或前面接了別的目錄（`${root}/docs/a.md`）。
// 路徑指到別的資料夾的同名檔（'docs/design-atlas/README.md' 對 skill-flow 的 README.md）不算
const pointsTo = (literal, file) => literal === file || file.endsWith(`/${literal}`) || literal.endsWith(`/${file}`);
const literalPath = (source, file) => [...source.matchAll(LITERAL)].some((m) => pointsTo(m[1], file));
const literalDir = (source, dir) => [...source.matchAll(LITERAL)].some((m) => m[1] === dir || m[1].endsWith(`/${dir}`) || dir.endsWith(`/${m[1]}`));

/**
 * 原始碼是否讀到這個檔：提到完整路徑或檔名；或（不在 scripts 下時）提到它所在的資料夾，而且同一份原始碼有列舉資料夾的呼叫。
 */
export function mentions(source, file) {
  if (literalPath(source, file)) return true;
  if (file.startsWith('scripts/') || !LISTS_DIR.test(source)) return false;
  const dir = path.posix.dirname(file);
  if (dir === '.') return false;
  const segments = dir.split('/');
  const joined = new RegExp(segments.map((s) => `['"\`]${escape(s)}['"\`]`).join('\\s*,\\s*'));
  return literalDir(source, dir) || joined.test(source);
}

/**
 * tests：node 測試的路徑（相對 repo 根目錄）。read(path)：回傳原始碼，沒有這個檔回傳 null。
 * 回傳 readersOf(file)：會匯入或讀到 file 的測試路徑清單。
 */
export function createNodeReaders({ tests, read }) {
  const sources = new Map();
  const source = (p) => {
    if (!sources.has(p)) sources.set(p, read(p));
    return sources.get(p);
  };
  const importsOf = (p) => {
    const text = source(p);
    if (text === null || text === undefined) return [];
    const out = [];
    for (const m of text.matchAll(IMPORT_RE)) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(p), m[1]));
      const hit = EXTS.map((e) => resolved + e).find((c) => source(c) !== null && source(c) !== undefined);
      out.push(hit ?? resolved);
    }
    return out;
  };
  const closures = new Map();
  const closure = (test) => {
    if (closures.has(test)) return closures.get(test);
    const seen = new Set([test]);
    const queue = [test];
    while (queue.length > 0) for (const next of importsOf(queue.shift())) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    closures.set(test, seen);
    return seen;
  };
  return (file) => tests.filter((t) => {
    if (t === file) return false;
    const reach = closure(t);
    if (reach.has(file)) return true;
    return [...reach].some((p) => {
      const text = source(p);
      return typeof text === 'string' && mentions(text, file);
    });
  });
}

function listTests(root, dir = 'scripts') {
  const out = [];
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') out.push(...listTests(root, rel)); }
    else if (/\.test\.mjs$/.test(entry.name)) out.push(rel);
  }
  return out;
}

/** 真實環境：掃 scripts 下所有 *.test.mjs。 */
export function nodeReaders(root) {
  let readersOf = null;
  return (file) => {
    // 第一次用到才掃。沒有 scripts 資料夾（例如暫存的測試 repo）就是沒有任何 node 測試
    readersOf ??= createNodeReaders({
      tests: existsSync(path.join(root, 'scripts')) ? listTests(root) : [],
      read: (p) => { try { return readFileSync(path.join(root, p), 'utf8'); } catch { return null; } },
    });
    return readersOf(file);
  };
}
