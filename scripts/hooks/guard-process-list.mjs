// 查行程的命令會把環境變數（含金鑰）印進對話紀錄時，在執行前擋下（#1646）。由 guard-heavy.mjs 的入口呼叫。
//
// 為什麼：在 macOS 上，改過自己標題的行程（例如 `npm exec`），啟動參數後面會接著環境變數。
// 所以凡是印出啟動參數的寫法都會帶出金鑰，不只 `ps -E`。2026-12-26 在開發機逐一只數次數查證：
// - 會印出：`pgrep` 同時用 -f 與 -l；`ps` 不指定欄位（ps aux、ps -ef、ps -p 123）；欄位含 command 或 args；-O。
// - 不會印出：`pgrep -f`；`ps -o` 的欄位只有 pid、etime、comm 這類；`ps -c`（只印程式名稱）。
// - 只有 -E 或 e、欄位沒有啟動參數時不會印出，因為環境變數接在啟動參數後面。
//
// 這是防呆，不是安全邊界。下列寫法不分析，會放行：
// - 變數展開出來的命令或欄位（$CMD、ps -o "$FMT"）
// - 腳本檔、python、find -exec、ssh 等由別的程式執行的命令
// - 沒有加引號的 heredoc 內文裡的 $( )
// 已知會多擋的寫法：陣列 `tools=(ps pgrep)` 與 case 的樣式 `ps)`，因為括號一律當成命令的分隔。改寫字串就能過。
//
// 不沿用 skill-flow 的 splitStatements：它會把 $( ) 從中間切開，也不略過註解，這裡兩個都需要。
import { BLOCK_LEADERS, HEREDOC, argsOf, commandName, rawOf, shellWords, skipDouble, skipHeredocBody, skipParen, skipSingle } from './skill-flow/shell-text.mjs';

const MESSAGE = [
  '改用兩步：先用 `pgrep -f <字串>` 取行程編號，再用 `ps -o pid,etime,comm -p <編號>` 看時間與名稱。',
  '原因：啟動參數後面可能接著環境變數，金鑰會留在對話紀錄裡。只要看行程還在不在時，把輸出導到 /dev/null。',
].join('\n');

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const KEYWORDS = new Set([...BLOCK_LEADERS, 'if', 'while', 'until']);
// 包著後面命令的命令，與它們後面要接一個值的旗標
const WRAPPERS = {
  time: 'o', nohup: '', command: '', exec: 'a', env: 'uCSP', nice: 'n', sudo: 'ugCDhpRTU', timeout: 'ks', caffeinate: 'tw', stdbuf: 'ioe', xargs: 'IJLnPRsSE',
};
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** 切成一個一個命令，每個是 { text, heredoc }。引號、$( ) 與 heredoc 內文裡的分隔符不切。 */
function splitCommands(s) {
  const out = [];
  let text = '';
  let line = [];
  let tags = [];
  let i = 0;
  const push = () => {
    if (text.trim()) {
      out.push({ text, heredoc: null });
      line.push(out.at(-1));
    }
    text = '';
  };
  const take = (end) => {
    text += s.slice(i, end);
    i = end;
  };
  while (i < s.length) {
    const c = s[i];
    const next = s[i + 1];
    if (c === '\\') take(i + 2);
    else if (c === "'") take(skipSingle(s, i));
    else if (c === '"') take(skipDouble(s, i));
    else if (c === '$' && next === '(') take(skipParen(s, i + 2));
    else if (c === '`') {
      const end = s.indexOf('`', i + 1);
      take(end < 0 ? s.length : end + 1);
    } else if (c === '#' && (i === 0 || /[\s;&|()]/.test(s[i - 1]))) {
      const end = s.indexOf('\n', i);
      i = end < 0 ? s.length : end;
    } else if (c === '<' && next === '<') {
      const m = s[i + 2] === '<' ? null : s.slice(i).match(HEREDOC);
      if (m) tags.push(m[2] ?? m[3] ?? m[4]);
      take(i + (m ? m[0].length : s[i + 2] === '<' ? 3 : 2));
    } else if (c === '\n') {
      push();
      i += 1;
      for (const tag of tags) {
        const { body, end } = skipHeredocBody(s, i, tag);
        for (const cmd of line) cmd.heredoc = body;
        i = end;
      }
      line = [];
      tags = [];
    } else if (c === '&' && (next === '>' || /[<>]/.test(s[i - 1] ?? ''))) take(i + 1); // 2>&1、&>檔案
    else if (';&|()'.includes(c)) {
      push();
      i += 1;
    } else take(i + 1);
  }
  push();
  return out;
}

/**
 * 逐一讀旗標。values 是後面要接一個值的旗標。每個旗標呼叫 onFlag(字母, 值)。
 * 回傳第一個不是旗標的位置；all 為 true 時不停在那裡，看完全部的字。
 */
function readFlags(args, values, onFlag, all = false) {
  let i = 0;
  for (; i < args.length; i += 1) {
    if (args[i] === '--') return i + 1;
    if (!/^-./.test(args[i])) {
      if (all) continue;
      break;
    }
    if (args[i].startsWith('--')) continue;
    for (let k = 1; k < args[i].length; k += 1) {
      const flag = args[i][k];
      if (!values.includes(flag)) onFlag(flag, null);
      else {
        const rest = args[i].slice(k + 1);
        if (rest === '') i += 1;
        onFlag(flag, rest === '' ? (args[i] ?? '') : rest);
        break;
      }
    }
  }
  return i;
}

/** 剝掉 if、NAME=值、sudo、xargs 這類前綴，回傳真正執行的命令。`command -v ps` 只查位置，回傳空的。 */
function innerCommand(args) {
  let w = args;
  for (;;) {
    while (w.length > 0 && (KEYWORDS.has(w[0]) || ASSIGNMENT.test(w[0]))) w = w.slice(1);
    const name = (w[0] ?? '').replace(/^.*\//, '');
    if (!Object.hasOwn(WRAPPERS, name)) return w;
    let lookup = false;
    const rest = w.slice(1);
    w = rest.slice(readFlags(rest, WRAPPERS[name], (flag) => {
      if (name === 'command' && /[vV]/.test(flag)) lookup = true;
    }));
    if (lookup) return [];
    if (name === 'timeout') w = w.slice(1); // 時間
  }
}

const pgrepLeaks = (args) => {
  const seen = new Set();
  readFlags(args, 'FGPUdgtu', (flag) => seen.add(flag), true);
  return seen.has('f') && seen.has('l') && !seen.has('q');
};

const hasArguments = (columns) => columns.split(/[\s,]+/).some((c) => /^(command|args|cmd)$/i.test(c.replace(/=.*$/, '')));

/** `ps` 會不會印出啟動參數。欄位的規則和順序有關：第一個 -o 換掉預設欄位，之後的 -o、-O、-f、-j、-l、-v、-M 再往上加。 */
function psLeaks(args) {
  const bsd = args.length > 0 && /^[A-Za-z]/.test(args[0]); // ps aux：第一個字沒有 -，而且 u、g 後面不接值
  const words = bsd ? [`-${args[0]}`, ...args.slice(1)] : args;
  let shows = true;
  let chosen = false;
  let nameOnly = false;
  const onFlag = (flag, value) => {
    if (flag === 'c' || flag === 'L') nameOnly = true;
    else if (flag === 'o') {
      shows = (chosen && shows) || hasArguments(value);
      chosen = true;
    } else if ('fjlvMO'.includes(flag) && chosen) shows = true;
  };
  if (bsd) {
    const own = /[GOoptU]$/.test(words[0]) ? 2 : 1; // 第一個字最後的旗標要接值時，值是下一個字
    readFlags(words.slice(0, own), 'GOoptU', onFlag);
    readFlags(words.slice(own), 'GgOoptUu', onFlag, true);
  } else readFlags(words, 'GgOoptUu', onFlag, true);
  return shows && !nameOnly;
}

/** 交給 bash、sh 執行的命令文字：-c 的值；沒有 -c 也沒有腳本檔，或有 -s 時，是 heredoc 的內文。 */
function shellScript(args, heredoc) {
  const at = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
  if (at >= 0) return args[at + 1];
  let stdin = false;
  const end = readFlags(args, 'oO', (flag) => {
    if (flag === 's') stdin = true;
  });
  return stdin || end >= args.length ? heredoc : null;
}

/** 標準輸出整個丟掉：只看結束碼，沒有東西會留在對話紀錄。 */
const isSilent = (words) => words.some((w, i) => (w.op === '>' || w.op === '>>') && rawOf(words[i + 1]) === '/dev/null');

function findLeak(command) {
  for (const { text, heredoc } of splitCommands(command)) {
    const words = shellWords(text);
    // $( ) 與反引號裡的命令也會執行，雙引號裡的也算
    for (const part of words.flatMap((w) => w.parts ?? [])) {
      const inner = part.sub ?? (part.raw?.startsWith('`') ? part.raw.replace(/^`|`$/g, '') : null);
      const hit = inner ? findLeak(inner) : null;
      if (hit) return hit;
    }
    const args = innerCommand(argsOf(words).map(rawOf).filter((a) => a !== '&'));
    const name = commandName({ parts: [{ text: args[0] ?? '' }] });
    const rest = args.slice(1);
    if (name === 'eval') {
      const hit = findLeak(rest.join(' '));
      if (hit) return hit;
    } else if (SHELLS.has(name)) {
      const script = shellScript(rest, heredoc);
      const hit = script ? findLeak(script) : null;
      if (hit) return hit;
    } else if ((name === 'pgrep' && pgrepLeaks(rest)) || (name === 'ps' && psLeaks(rest))) {
      if (!isSilent(words)) return name;
    }
  }
  return null;
}

/**
 * 判斷一個 Bash 命令字串會不會把環境變數印進對話紀錄。切不開的命令放行。
 * @param {string} command
 * @returns {{ block: false } | { block: true, message: string }}
 */
export function decideProcessList(command) {
  let name = null;
  try {
    // <<\EOF 和 <<'EOF' 意思相同，換成共用的 heredoc 比對認得的寫法
    name = findLeak(String(command ?? '').replace(/<<(-?)[ \t]*\\(\w+)/g, "<<$1'$2'"));
  } catch {
    return { block: false };
  }
  if (!name) return { block: false };
  return { block: true, message: `被擋下：這個 \`${name}\` 的寫法會印出啟動參數，可能連環境變數裡的金鑰一起印出。\n${MESSAGE}` };
}
