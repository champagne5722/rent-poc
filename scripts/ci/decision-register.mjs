// 已定事項對照表（docs/decisions/register.json）的檢查（#1723）。
//
//   node scripts/ci/decision-register.mjs            只查表本身，不連網
//   node scripts/ci/decision-register.mjs --tickets  再查 GitHub 的票與原話出處
//
// 結束碼：0 通過；1 表有問題；2 有項目沒有檢查到（連不到 GitHub），不可當成通過。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = new URL('../../', import.meta.url);
const REGISTER = 'docs/decisions/register.json';
const REPOSITORY = 'champagne5722/rent-poc';

const STATUSES = ['已做到', '做了一部分', '已定還沒做', '照舊'];
const NOT_DONE = ['做了一部分', '已定還沒做'];
const KINDS = ['原話', '主控解讀', '沒查到原話'];

/** JSON.parse 遇到重複的鍵只會留後面那個，同一條寫兩次狀態就看不出來，所以另外掃一次。 */
function duplicateKeys(raw) {
  const token = /"(?:\\.|[^"\\])*"|[{}\[\]:,]/g;
  const stack = [];
  const found = [];
  let pending = null;
  for (const [text] of raw.matchAll(token)) {
    if (text === '{') stack.push(new Set());
    else if (text === '[') stack.push(null);
    else if (text === '}' || text === ']') stack.pop();
    else if (text === ':') {
      const keys = stack.at(-1);
      if (keys && pending !== null) {
        const key = JSON.parse(pending);
        if (keys.has(key)) found.push(key);
        keys.add(key);
      }
    }
    pending = text.startsWith('"') ? text : null;
  }
  return found;
}

export function parseRegister(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { data: null, problems: [`${REGISTER} 不是合法的 JSON：${error.message}`] };
  }
  return { data, problems: duplicateKeys(raw).map((key) => `${REGISTER} 有重複的鍵：${key}`) };
}

const blank = (value) => typeof value !== 'string' || value.trim() === '';
const normalize = (text) => String(text).replace(/[\s「」『』"“”'，。,.；;：:？?！!>*`]/g, '');

export function checkRegister(data) {
  if (!Array.isArray(data?.items) || data.items.length === 0) return ['對照表沒有任何條目'];
  const problems = [];
  const ids = new Set();
  const contents = new Map();
  for (const item of data.items) {
    const id = item.id ?? '(沒有編號)';
    const report = (message) => problems.push(`${id}：${message}`);
    if (!/^[SI]\d{2,}$/.test(id)) report('編號格式必須是 S01 或 I01');
    if (ids.has(id)) report('編號重複，同一條只能有一個狀態');
    ids.add(id);

    if (blank(item.content)) report('沒有內容');
    else {
      const key = normalize(item.content);
      if (contents.has(key)) report(`內容與 ${contents.get(key)} 相同，同一件事只能記一條`);
      contents.set(key, id);
    }

    if (!STATUSES.includes(item.status)) report(`沒有狀態（必須是 ${STATUSES.join('、')} 之一）`);
    if (!KINDS.includes(item.kind)) report(`出處性質必須是 ${KINDS.join('、')} 之一`);
    if (id.startsWith('I') && item.kind !== '主控解讀') report('I 開頭的條目是主控解讀，不得改標成別的');

    const quotes = Array.isArray(item.quotes) ? item.quotes : [];
    if (item.kind === '原話') {
      if (quotes.length === 0) report('標成原話卻沒有附原話');
      if (quotes.some((quote) => blank(quote.text))) report('原話是空的');
      if (quotes.some((quote) => !/^\d{4}-\d{2}-\d{2}$/.test(quote.date ?? ''))) report('原話沒有日期');
    } else if (quotes.length > 0) {
      report('不是原話的條目不得附原話');
    }
    if (!Array.isArray(item.sources) || item.sources.length === 0) report('沒有出處');

    const tickets = Array.isArray(item.tickets) ? item.tickets : [];
    if (tickets.some((ticket) => !Number.isInteger(ticket))) report('票號必須是整數');
    if (NOT_DONE.includes(item.status)) {
      if (tickets.length === 0) report('還沒做到卻沒有票');
      if (blank(item.gap)) report('還沒做到卻沒寫差在哪');
    }
    if (item.status === '已做到' && !blank(item.gap)) report('狀態是已做到，卻又寫了差在哪');
  }
  for (const prefix of ['S', 'I']) {
    const numbers = [...ids].filter((id) => id.startsWith(prefix)).map((id) => Number(id.slice(1)));
    for (let n = 1; n <= Math.max(0, ...numbers); n += 1) {
      const id = `${prefix}${String(n).padStart(2, '0')}`;
      if (!ids.has(id)) problems.push(`${id}：缺這一條。條目不得刪除，作廢的改內容並保留編號`);
    }
  }
  return problems;
}

/** 查 GitHub：票的開關狀態，以及原話是否真的出現在出處。查不到的列在 unchecked，不算通過。 */
export async function checkTickets(data, fetchJson, readFile = readRepoFile) {
  const problems = [];
  const unchecked = [];
  const cache = new Map();
  const get = (path) => {
    if (!cache.has(path)) cache.set(path, fetchJson(path));
    return cache.get(path);
  };
  const umbrella = new Set(data.umbrella_tickets ?? []);

  async function ticketState(number) {
    try {
      const issue = await get(`issues/${number}`);
      return issue.pull_request ? 'pull' : issue.state;
    } catch (error) {
      if (error.status === 404 || error.status === 410) return 'missing';
      throw error;
    }
  }

  async function sourceTexts(source) {
    const comment = /^(?:#|PR )(\d+) comment (\d+)$/.exec(source);
    if (comment) return [(await get(`issues/comments/${comment[2]}`)).body ?? ''];
    const issue = /^(?:#|PR )(\d+)$/.exec(source);
    if (!issue) return [readFile(source)];
    const texts = [(await get(`issues/${issue[1]}`)).body ?? ''];
    for (let page = 1; ; page += 1) {
      const list = await get(`issues/${issue[1]}/comments?per_page=100&page=${page}`);
      texts.push(...list.map((entry) => entry.body ?? ''));
      if (list.length < 100) return texts;
    }
  }

  for (const item of data.items) {
    try {
      if (NOT_DONE.includes(item.status)) {
        const own = item.tickets.filter((ticket) => !umbrella.has(ticket));
        const relevant = own.length > 0 ? own : item.tickets;
        const states = [];
        for (const ticket of relevant) {
          const state = await ticketState(ticket);
          if (state === 'missing') problems.push(`${item.id}：#${ticket} 不存在`);
          if (state === 'pull') problems.push(`${item.id}：#${ticket} 是 PR，不是票`);
          states.push(state);
        }
        if (states.length > 0 && states.every((state) => state === 'closed')) {
          problems.push(`${item.id}：${relevant.map((n) => `#${n}`).join('、')} 已關，狀態卻還是「${item.status}」`);
        }
      }
      if (item.kind === '原話') {
        const texts = [];
        for (const source of item.sources) texts.push(...(await sourceTexts(source)));
        const haystack = texts.map(normalize);
        for (const quote of item.quotes) {
          if (!haystack.some((text) => text.includes(normalize(quote.text)))) {
            problems.push(`${item.id}：原話「${quote.text}」在出處裡找不到`);
          }
        }
      }
    } catch (error) {
      unchecked.push(`${item.id}：沒有檢查（${error.status ?? error.message}）`);
    }
  }
  return { problems, unchecked };
}

function readRepoFile(source) {
  const url = new URL(source, REPO_ROOT);
  if (!url.href.startsWith(REPO_ROOT.href) || !fs.existsSync(url)) return '';
  return fs.readFileSync(url, 'utf8');
}

async function githubJson(path) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/${path}`, {
    headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw Object.assign(new Error(`GitHub 回應 ${response.status}`), { status: response.status });
  return response.json();
}

export async function run({ raw, tickets = false, fetchJson = githubJson, log = console.log }) {
  const { data, problems } = parseRegister(raw);
  if (data) problems.push(...checkRegister(data));
  let unchecked = [];
  // 表本身有錯時先修表；這時查票的結果不可靠。
  if (tickets && problems.length === 0) {
    const result = await checkTickets(data, fetchJson);
    problems.push(...result.problems);
    unchecked = result.unchecked;
  }
  for (const line of [...problems, ...unchecked]) log(line);
  if (problems.length > 0) return 1;
  if (unchecked.length > 0) {
    log(`沒有檢查：${unchecked.length} 條連不到 GitHub，這次的結果不能當成沒問題。`);
    return 2;
  }
  log(tickets ? '對照表、票的狀態與原話出處檢查通過。' : '對照表離線檢查通過（沒有查票的狀態）。');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const raw = fs.readFileSync(new URL(REGISTER, REPO_ROOT), 'utf8');
  process.exitCode = await run({ raw, tickets: process.argv.includes('--tickets') });
}
