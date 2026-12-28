// 擋「$名稱」後面直接接非 ASCII 字（#1764），例如 "$x，"。
// bash 逐個位元組用 isalnum 判斷變數名到哪裡結束。macOS 的 UTF-8 語系把全形標點與中文字的第一個位元組
// 當成字母，於是讀到另一個變數：set -u 下整支腳本中斷，沒有 set -u 時變數的值消失、字變成亂碼。
// 只比對文字，不解析 shell 語法：引號、註解、heredoc 裡的也算。解析語法的版本漏過行尾續行，
// 也誤擋含連字號的 heredoc 標記（PR 1765 第 1 次盲審）。
// 一律寫成 ${名稱}。真的不能改時，在同一行寫「# 非 ASCII 例外：理由」。
// 範圍是 scripts/ 底下的 shell 檔。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const BARE = /\$[A-Za-z_][A-Za-z0-9_]*(?=[^\x00-\x7f])/;
const EXCEPTION = /# 非 ASCII 例外：\s*\S/;

/** 回傳 [{ line, text }]。行尾反斜線的下一行接在一起比對（bash 會接起來），行號用開頭那一行。 */
export function findBare(src) {
  const hits = [];
  let joined = '';
  let start = null;
  src.split('\n').forEach((line, i, all) => {
    start ??= i + 1;
    if (line.endsWith('\\') && i < all.length - 1) {
      joined += line.slice(0, -1);
      return;
    }
    joined += line;
    if (BARE.test(joined) && !EXCEPTION.test(joined)) hits.push({ line: start, text: joined.trim() });
    joined = '';
    start = null;
  });
  return hits;
}

/** dir 底下的 shell 檔：副檔名 .sh、.bash，或第一行是 shell 的 shebang。 */
function shellFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : shellFiles(full);
    if (!entry.isFile()) return [];
    const shell = /\.(sh|bash)$/.test(entry.name) || /^#!.*[/ ](ba|da|z)?sh\b/.test(fs.readFileSync(full, 'utf8').split('\n', 1)[0]);
    return shell ? [full] : [];
  });
}

const hitLines = (src) => findBare(src).map((h) => h.line);

test('$名稱後面直接接非 ASCII 要抓到，引號、註解、heredoc 裡的也算', () => {
  const bad = [
    'echo "值 $x，結束"',
    'echo $x。',
    'echo "「$label」"',
    'echo "$_a1（說明）"',
    'echo "$x元"',
    "echo '$x，'",
    'echo \\$x，',
    '# 預設 $HOME（資料磁碟）',
    "cat <<'EOF'\n$x，\nEOF",
  ];
  for (const src of bad) assert.equal(findBare(src).length, 1, src);
  assert.deepEqual(hitLines('x=1\n\necho "$x，"\n'), [3]);
});

test('行尾續行：盲審的反例，以及名稱或標點被拆到下一行', () => {
  assert.deepEqual(hitLines('x=ok\necho foo\\\n#$x，\n'), [2]);
  assert.deepEqual(hitLines('echo "$x\\\n，"'), [1]);
  assert.deepEqual(hitLines('echo "$lab\\\nel」"'), [1]);
});

test('一般寫法不擋', () => {
  const fine = [
    'echo "${x}，"',
    'echo "$x ，" "$x, $x. $x/檔" "$x"，',
    'echo "$1，$?。$#、$@：$*；$$（"',
    'echo "$(date)，$((x + 1))。"',
    'cat <<END-TAG\nnormal\nEND-TAG',
    'echo "a \\\n，"',
  ];
  for (const src of fine) assert.deepEqual(findBare(src), [], src);
});

test('例外要寫在同一行而且有理由', () => {
  assert.deepEqual(findBare("sh -c ': \"$x，\"' # 非 ASCII 例外：故意重現"), []);
  assert.equal(findBare("sh -c ': \"$x，\"' # 非 ASCII 例外：").length, 1);
  assert.equal(findBare("# 非 ASCII 例外：寫在上一行不算\necho '$x，'").length, 1);
});

test('scripts/ 底下的 shell 檔沒有這種寫法', () => {
  const files = shellFiles(path.join(REPO, 'scripts'));
  assert.ok(files.some((f) => f.endsWith(`${path.sep}heavy.sh`)), '沒有掃到 scripts/heavy.sh');
  const problems = files.flatMap((file) => findBare(fs.readFileSync(file, 'utf8')).map((h) => `${path.relative(REPO, file)}:${h.line}: ${h.text}`));
  assert.deepEqual(problems, [], `變數後面接非 ASCII 字時要寫成 \${名稱}：\n${problems.join('\n')}`);
});
