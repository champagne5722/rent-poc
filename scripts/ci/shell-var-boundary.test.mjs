// 擋「沒加大括號的變數後面直接接非 ASCII 字元」（#1764），例如 "$x，"。
// bash 逐個位元組用 isalnum 判斷變數名到哪裡結束。macOS 的 UTF-8 語系把全形標點與中文字的第一個位元組
// 當成字母，於是讀到另一個變數：set -u 下整支腳本中斷，沒有 set -u 時變數的值消失、字變成亂碼。
// 寫成 ${x}， 就沒有這個問題。
// 只看 bash 會展開的位置：單引號、$'…'、註解、\$、結尾標記有引號的 heredoc 不算。
// 範圍是 scripts/ 底下的 shell 檔。看不到的情況：單引號或有引號的 heredoc 裡的字之後交給另一個 shell 執行。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const HEREDOC = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([A-Za-z_][A-Za-z0-9_]*))/y;
const NAME = /\$[A-Za-z_][A-Za-z0-9_]*/y;
const WORD_START = /[\s;&|()<>`]/;

const matchAt = (re, s, i) => {
  re.lastIndex = i;
  return re.exec(s);
};

/** 回傳 { hits: [{ line, text }], complete }。complete 是 false 代表引號或 heredoc 沒有配對到，結果不可信。 */
export function scanShell(src) {
  const hits = [];
  let complete = true;
  const lineOf = (i) => src.slice(0, i).split('\n').length;

  // i 指向 $。回傳下一個要讀的位置。
  function dollar(i) {
    if (src[i + 1] === '(') return src[i + 2] === '(' ? arithmetic(i + 3) : code(i + 2, ')');
    const m = matchAt(NAME, src, i);
    if (!m) return i + (/[0-9@*#?$!-]/.test(src[i + 1] ?? '') ? 2 : 1);
    const end = i + m[0].length;
    if (src.charCodeAt(end) > 127) {
      const line = lineOf(i);
      hits.push({ line, text: src.split('\n')[line - 1].trim() });
    }
    return end;
  }

  // $(( )) 與 (( ))：裡面的 << 是位移，不是 heredoc
  function arithmetic(i) {
    let depth = 2;
    while (i < src.length && depth > 0) {
      if (src[i] === '$') i = dollar(i);
      else {
        if (src[i] === '(') depth += 1;
        else if (src[i] === ')') depth -= 1;
        i += 1;
      }
    }
    if (depth > 0) complete = false;
    return i;
  }

  function single(i, escapes) {
    while (i < src.length && src[i] !== "'") i += escapes && src[i] === '\\' ? 2 : 1;
    if (i >= src.length) complete = false;
    return i + 1;
  }

  function double(i) {
    while (i < src.length) {
      if (src[i] === '\\') i += 2;
      else if (src[i] === '"') return i + 1;
      else if (src[i] === '$') i = dollar(i);
      else if (src[i] === '`') i = code(i + 1, '`');
      else i += 1;
    }
    complete = false;
    return i;
  }

  function heredocBody(i, { tag, dash, quoted }) {
    while (i < src.length) {
      let end = src.indexOf('\n', i);
      if (end < 0) end = src.length;
      const line = src.slice(i, end);
      if ((dash ? line.replace(/^\t+/, '') : line) === tag) return end + 1;
      if (quoted) i = end + 1;
      else {
        while (i < end) {
          if (src[i] === '\\') i += 2;
          else if (src[i] === '$') i = dollar(i);
          else i += 1;
        }
        i = Math.max(i, end + 1);
      }
    }
    complete = false;
    return i;
  }

  // closer：null 是整個檔；')' 是 $( ) 裡面；'`' 是反引號裡面
  function code(i, closer) {
    let parens = 0;
    let cases = 0;
    const pending = [];
    while (i < src.length) {
      const c = src[i];
      const wordStart = i === 0 || WORD_START.test(src[i - 1]);
      if (c === closer && parens === 0 && !(c === ')' && cases > 0)) return i + 1;
      if (c === '\\') i += 2;
      else if (c === '\n') {
        i += 1;
        while (pending.length > 0) i = heredocBody(i, pending.shift());
      } else if (c === '#' && wordStart) {
        while (i < src.length && src[i] !== '\n') i += 1;
      } else if (c === "'") i = single(i + 1, false);
      else if (c === '$' && src[i + 1] === "'") i = single(i + 2, true);
      else if (c === '"') i = double(i + 1);
      else if (c === '$') i = dollar(i);
      else if (c === '`') i = code(i + 1, '`');
      else if (c === '(' && src[i + 1] === '(' && wordStart) i = arithmetic(i + 2);
      else if (c === '<' && src[i + 1] === '<') {
        const m = src[i + 2] === '<' ? null : matchAt(HEREDOC, src, i);
        if (m) pending.push({ dash: m[1] === '-', tag: m[2] ?? m[3] ?? m[5], quoted: Boolean(m[2] ?? m[3] ?? m[4]) });
        i += m ? m[0].length : src[i + 2] === '<' ? 3 : 2;
      } else {
        if (c === '(') parens += 1;
        else if (c === ')' && parens > 0) parens -= 1;
        else if (wordStart && /^case\s/.test(src.slice(i, i + 5))) cases += 1;
        else if (wordStart && /^esac(?![A-Za-z0-9_])/.test(src.slice(i, i + 5))) cases -= 1;
        i += 1;
      }
    }
    if (closer !== null || pending.length > 0) complete = false;
    return i;
  }

  code(0, null);
  return { hits, complete };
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

const hitLines = (src) => scanShell(src).hits.map((h) => h.line);

test('會展開的位置，變數後面直接接非 ASCII 要抓到', () => {
  const bad = [
    'echo "值 $x，結束"',
    'echo $x。',
    'echo "「$label」"',
    'echo "$_a1（說明）"',
    'echo "$x元"',
    'echo "$(printf %s "$x，")"',
    'y=`echo "$x："`',
    'echo "$(( 1 << 2 )) $x；"',
    "echo \"it's $x，\"",
    'echo "${a:-$x，}"',
    'cat <<EOF\n目前 $x。\nEOF',
    "# don't\necho \"$x，\"",
    "cat <<'EOF'\n$x，\nEOF\necho \"$x，\"",
    'y=$(case $x in a) echo 1 ;; esac); echo "$y，"',
    'echo ${#arr[@]} $# "$x，"',
  ];
  for (const src of bad) {
    const got = scanShell(src);
    assert.equal(got.hits.length, 1, src);
    assert.equal(got.complete, true, src);
  }
  assert.deepEqual(hitLines('x=1\n\necho "$x，"\n'), [3]);
});

test('一般寫法不誤擋', () => {
  const fine = [
    'echo "${x}，"',
    'echo "$x ，" "$x, $x. $x/檔" "$x"，',
    'echo "$1，$?。$#、$@：$*；$$（"',
    'echo "$(date)，$((x + 1))。"',
    "echo '$x，'",
    "echo $'$x，'",
    'echo \\$x，',
    'echo "\\$x，"',
    '# 預設 $HOME（資料磁碟）',
    'true # $x，',
    "cat <<'EOF'\n$x，\nEOF",
    'cat <<\\EOF\n$x，\nEOF',
    'cat <<EOF\n\\$x，\nEOF',
    "grep -c x <<<'$x，'",
  ];
  for (const src of fine) assert.deepEqual(scanShell(src), { hits: [], complete: true }, src);
});

test('引號或 heredoc 沒配對到時回報讀不完，不當成通過', () => {
  for (const src of ['echo "abc', "echo 'abc", 'cat <<EOF\nabc', 'echo $(date']) assert.equal(scanShell(src).complete, false, src);
});

test('scripts/ 底下的 shell 檔沒有這種寫法', () => {
  const files = shellFiles(path.join(REPO, 'scripts'));
  assert.ok(files.some((f) => f.endsWith(`${path.sep}heavy.sh`)), '沒有掃到 scripts/heavy.sh');
  const problems = files.flatMap((file) => {
    const rel = path.relative(REPO, file);
    const { hits, complete } = scanShell(fs.readFileSync(file, 'utf8'));
    return [...(complete ? [] : [`${rel}：引號或 heredoc 讀不完，檢查程式要補這個寫法`]), ...hits.map((h) => `${rel}:${h.line}: ${h.text}`)];
  });
  assert.deepEqual(problems, [], `變數後面接非 ASCII 字元時要寫成 \${名稱}：\n${problems.join('\n')}`);
});
