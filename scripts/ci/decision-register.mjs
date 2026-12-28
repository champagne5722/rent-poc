// 已定事項對照表（docs/decisions/register.json）的檢查（#1723）。
//
//   node scripts/ci/decision-register.mjs            查表本身，並和 dev 上的版本比對；不連網
//   node scripts/ci/decision-register.mjs --tickets  查表本身，再查 GitHub 的票、出處與原話
//   node scripts/ci/decision-register.mjs --spec <檔案>  列出規格「主控定」那一節沒寫來源的條列
//   加上 --report（每日排程用）：有問題或沒檢查到時，在 report_issue 指的票留一則並更新同一則。
//
// 結束碼：0 通過；1 表有問題；2 有項目沒有檢查到（連不到 GitHub、比對不到基準），不可當成通過。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = new URL('../../', import.meta.url);
const REGISTER = 'docs/decisions/register.json';
const REPOSITORY = 'champagne5722/rent-poc';
const FALLBACK_REPORT_ISSUE = 1723; // 表壞到讀不出 report_issue 時用

const PENDING = '待確認';
const STATUSES = ['已做到', '沒驗到', '做了一部分', '已定還沒做', '照舊', '作廢', PENDING];
const NEEDS_GAP = ['沒驗到', '做了一部分', '已定還沒做'];
const NO_GAP = ['已做到', '照舊', '作廢'];
// 改成這幾個狀態代表「不再追」，必須留理由與證據。
const CLOSING = ['已做到', '沒驗到', '照舊', '作廢'];
const KINDS = ['原話', '轉述', '主控解讀'];
const LEVELS = ['逐字', '轉寫'];
const BASIS_TYPES = ['法條', '公告事項', '範本', '判決', '沒有明文', '不是規則'];
// 條號：第 3 條、第三條、第 3 條之 1、第 3、4、5 條、第 10 至 12 條、第 3-1 條。「第十六點」不是條號。
const NUMBER = '[\\d０-９一二三四五六七八九十百千零〇]+(?:\\s*(?:之|-)\\s*[\\d一二三四五六七八九十]+)?';
const CLAUSE = new RegExp(`第\\s*${NUMBER}(?:\\s*(?:[、，,]|至|到|及|和|與)\\s*(?:第\\s*)?${NUMBER})*\\s*條`);
const HISTORY_FIELDS = ['content', 'kind', 'quotes', 'status', 'gaps', 'report_issue', 'umbrella_tickets'];
const SHORT_QUOTE = 6; // 這麼短的回答（Yes、B、不做社宅）單看看不出在答什麼
const TRANSCRIBED = /語音|簡體|簡轉繁|轉成繁體|可能有錯字/;
const REPORT_MARKER = '<!-- decision-register-report -->';
const REPORTER = 'github-actions[bot]';
const PR_COMMENT_SOURCE = /^PR \d+ comment \d+$/;
const COMMENT_SOURCE = /^(?:#|PR )(\d+) comment (\d+)$/;
const ISSUE_SOURCE = /^(?:#|PR )(\d+)$/;
const CONFIRM_SOURCE = /^#\d+ comment \d+$/; // 只認票的留言

const sequence = (prefix, last) => Array.from({ length: last }, (_, index) => `${prefix}${String(index + 1).padStart(2, '0')}`);
/** 2026-12-28 盤點匯入的完整編號。只准加，不准減；dev 上還沒有表時，靠這份清單擋住少一條。 */
export const SEED_IDS = [...sequence('S', 57), ...sequence('I', 13)];

export function checkSeed(data, required = SEED_IDS) {
  const present = new Set(list(data?.items).map((item) => item?.id));
  return required.filter((id) => !present.has(id)).map((id) => `${id}：盤點清單裡有這一條，表上沒有`);
}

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
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const normalize = (text) => String(text).replace(/[\s「」『』"“”'，。,.；;：:？?！!>*`]/g, '');
const validDate = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value;
const repoUrl = (file) => {
  const url = new URL(file, REPO_ROOT);
  return url.href.startsWith(REPO_ROOT.href) ? url : null;
};
const isRecord = (source) => COMMENT_SOURCE.test(source) || ISSUE_SOURCE.test(source);
const fileExists = (file) => Boolean(repoUrl(file) && fs.existsSync(repoUrl(file)) && fs.statSync(repoUrl(file)).isFile());

/** basis 寫得不對時回傳哪裡不對；寫對回傳 null。 */
function basisProblem(basis) {
  if (!isObject(basis) || !BASIS_TYPES.includes(basis.type)) return `basis.type 必須是 ${BASIS_TYPES.join('、')} 之一`;
  if (basis.type === '不是規則') return null;
  if (blank(basis.ref)) return `basis.type 是${basis.type}，必須在 basis.ref 寫依據`;
  if (basis.type === '沒有明文' && !CLAUSE.test(basis.ref)) return '寫「沒有明文」必須在 basis.ref 寫出查過哪幾條（至少一個「第…條」）';
  return null;
}

/** 這裡只看格式。那一則留言裡找不找得到使用者的回覆（text），每日查票時才查得到。 */
const isConfirmed = (item) =>
  isObject(item.confirmed) &&
  CONFIRM_SOURCE.test(item.confirmed.source ?? '') &&
  validDate(item.confirmed.date) &&
  !blank(item.confirmed.text) &&
  normalize(item.confirmed.text) !== '';

/** 語音轉文字的引文一定標「轉寫」（每日查票會擋標成逐字的），所以離線看分級就夠。轉寫也含簡轉繁。 */
const hasTranscribedQuote = (item) => list(item.quotes).some((quote) => quote?.level === '轉寫');

/**
 * 這一條為什麼還不能當成已定的事；沒有理由回傳 null。只看表本身，不連網。
 * 「新條目」是不在首次匯入清單（SEED_IDS，就是導入這條規則時 dev 上的全部條目）裡的編號；
 * 併入 dev 之後判定不變。
 */
export function pendingReason(item) {
  if (item.status === '作廢' || isConfirmed(item)) return null;
  if (item.kind === '轉述') return '轉述而沒有 confirmed';
  if (item.kind === '主控解讀') {
    return basisProblem(item.basis) ? '主控解讀沒有可用的 basis，也沒有 confirmed' : null;
  }
  if (!SEED_IDS.includes(item.id) && hasTranscribedQuote(item)) return '新增條目的引文是轉寫（語音或簡轉繁），沒有 confirmed';
  return null;
}

/** 別的檢查用：這一條能不能拿來當依據。待確認與作廢回 false。 */
export function isActive(item) {
  if (!isObject(item) || item.status === '作廢' || item.status === PENDING) return false;
  return pendingReason(item) === null;
}

function checkSourcing(item, report) {
  if (item.confirmed !== undefined && !isConfirmed(item)) {
    report('confirmed 要寫 { "source": "#票號 comment 留言編號", "date": "YYYY-MM-DD", "text": "使用者在那一則裡的原字" }');
  }
  if (item.basis !== undefined && basisProblem(item.basis)) report(basisProblem(item.basis));
  const reason = pendingReason(item);
  if (reason && item.status !== PENDING) {
    report(
      `${reason}，status 必須是 ${PENDING}。要啟用：把使用者的回覆照抄在一則票留言，填 confirmed（source 指那一則，text 是回覆的原字）` +
        (item.kind === '主控解讀' ? '；或填 basis（依據哪一條）' : ''),
    );
  }
  if (!reason && item.status === PENDING) report(`程式判得出這一條有效，status 不得寫 ${PENDING}`);
}

function checkQuotes(item, report) {
  const quotes = list(item.quotes);
  if (item.quotes !== undefined && !Array.isArray(item.quotes)) report('quotes 必須是陣列');
  if (item.kind !== '原話') {
    if (quotes.length > 0) report('不是原話的條目不得附原話');
    if (!validDate(item.date)) report('沒有有效的日期（YYYY-MM-DD）');
    return;
  }
  if (quotes.length === 0) report('標成原話卻沒有附原話');
  for (const quote of quotes) {
    if (!isObject(quote)) {
      report('quotes 裡有不是物件的值');
      continue;
    }
    if (blank(quote.text)) report('原話是空的');
    if (!validDate(quote.date)) report(`原話沒有有效的日期：${quote.date ?? '（空）'}`);
    if (!LEVELS.includes(quote.level)) report('原話必須分級：逐字（公開紀錄照原樣）或轉寫（紀錄寫明語音、簡轉繁）');
    if (blank(quote.source) || !list(item.sources).includes(quote.source)) report('原話的出處必須是一則，而且列在 sources');
    if (!blank(quote.text) && normalize(quote.text).length <= SHORT_QUOTE && blank(quote.context)) {
      report(`「${quote.text}」太短，必須連提問一起記在 context`);
    }
  }
}

function checkEvidence(item, report) {
  const evidence = list(item.evidence);
  if (['已做到', '照舊'].includes(item.status) && evidence.length === 0) report(`狀態是${item.status}，卻沒有附證據`);
  let files = 0;
  for (const entry of evidence) {
    if (blank(entry)) report('證據是空的');
    else if (!isRecord(entry)) {
      if (fileExists(entry)) files += 1;
      else report(`證據的檔案不存在：${entry}`);
    }
  }
  if (item.status === '已做到' && evidence.length > 0 && files === 0) report('已做到的證據至少要有一個程式或測試的檔案');
  if (item.status === '沒驗到' && blank(item.unverified)) report('標沒驗到必須在 unverified 寫沒驗到什麼');
  if (item.status === '已做到' && !blank(item.unverified)) report('狀態是已做到，卻又寫了沒驗到的部分');
  if (item.status === '已做到' && blank(item.reach)) report('已做到必須在 reach 寫使用者怎麼走到');
}

function checkGaps(item, umbrella, report) {
  if ('gap' in item || 'tickets' in item) report('缺口改寫在 gaps，每個缺口一張票，不再用 gap 與 tickets');
  if (item.gaps !== undefined && !Array.isArray(item.gaps)) report('gaps 必須是陣列');
  const gaps = list(item.gaps);
  if (NEEDS_GAP.includes(item.status) && gaps.length === 0) report('還沒做到卻沒寫缺口與票');
  if (NO_GAP.includes(item.status) && gaps.length > 0) report(`狀態是${item.status}，卻又列了缺口`);
  for (const gap of gaps) {
    if (!isObject(gap)) report('gaps 裡有不是物件的值');
    else {
      if (!Number.isInteger(gap.ticket)) report('缺口沒有整數的票號');
      if (blank(gap.what)) report('缺口沒寫差什麼');
      if (umbrella.has(gap.ticket)) report(`#${gap.ticket} 是總表，不能當缺口的票`);
    }
  }
}

export function checkRegister(data) {
  if (!Array.isArray(data?.items) || data.items.length === 0) return ['對照表沒有任何條目'];
  const problems = [];
  if (data.timezone !== 'Asia/Taipei') problems.push('timezone 必須是 Asia/Taipei，表內日期一律用台北時間');
  if (!Number.isInteger(data.report_issue)) problems.push('report_issue 必須是票號');
  const umbrella = new Set(list(data.umbrella_tickets));
  const byId = new Map();
  const contents = new Map();
  for (const [index, item] of data.items.entries()) {
    if (!isObject(item)) {
      problems.push(`第 ${index + 1} 個條目不是物件`);
      continue;
    }
    const id = typeof item.id === 'string' ? item.id : `第 ${index + 1} 個條目`;
    const report = (message) => problems.push(`${id}：${message}`);
    if (!/^[SI]\d{2,}$/.test(id)) report('編號格式必須是 S01 或 I01');
    if (byId.has(id)) report('編號重複，同一條只能有一個狀態');
    byId.set(id, item);

    if (blank(item.content)) report('沒有內容');
    else {
      const key = normalize(item.content);
      if (contents.has(key)) report(`內容與 ${contents.get(key)} 相同，同一件事只能記一條`);
      contents.set(key, id);
    }

    if (!STATUSES.includes(item.status)) report(`沒有狀態（必須是 ${STATUSES.join('、')} 之一）`);
    if (!KINDS.includes(item.kind)) report(`出處性質必須是 ${KINDS.join('、')} 之一`);
    if (id.startsWith('I') && item.kind !== '主控解讀') report('I 開頭的條目是主控解讀，不得改標成別的');

    if (!Array.isArray(item.sources) || item.sources.length === 0 || item.sources.some(blank)) report('出處沒寫或有空的');
    for (const source of list(item.sources)) {
      if (!blank(source) && !isRecord(source) && !fileExists(source)) report(`出處的檔案不存在：${source}`);
    }
    for (const source of [...list(item.sources), ...list(item.evidence)]) {
      if (PR_COMMENT_SOURCE.test(source)) report(`出處不得指到 PR 留言（裡面有審查內容）：${source}`);
    }
    checkQuotes(item, report);
    checkGaps(item, umbrella, report);
    checkEvidence(item, report);
    checkSourcing(item, report);
    if (item.status === '作廢' && blank(item.note)) report('作廢的條目必須在 note 寫為什麼');
    for (const entry of list(item.history)) {
      if (!isObject(entry) || !validDate(entry.date) || !HISTORY_FIELDS.includes(entry.field) || blank(entry.reason) || blank(entry.evidence)) {
        report('history 每一筆要有 date、field、reason、evidence');
      }
    }
  }
  for (const [id, item] of byId) {
    for (const other of list(item.related)) {
      if (!byId.has(other)) problems.push(`${id}：related 指到不存在的 ${other}`);
      else if (!list(byId.get(other).related).includes(id)) problems.push(`${other}：${id} 指到這一條，這一條也要指回去`);
    }
  }
  return problems;
}

/**
 * 和基準（dev 上的版本）比對。刪條目、改內容或原話、拿掉缺口、把狀態改成不再追，
 * 必須在同一次修改新增一筆 history 寫理由與證據。新增條目、缺口、出處與備註不受限。
 */
export function checkBaseline(data, before) {
  const problems = [];
  const current = new Map(list(data?.items).filter(isObject).map((item) => [item.id, item]));
  const added = (now, old) => {
    const known = new Set(list(old.history).map((entry) => JSON.stringify(entry)));
    return new Set(
      list(now.history)
        .filter((entry) => isObject(entry) && !known.has(JSON.stringify(entry)) && !blank(entry.reason) && !blank(entry.evidence))
        .map((entry) => entry.field),
    );
  };
  const kept = (now, old) => {
    const present = new Set(list(now).map((value) => JSON.stringify(value)));
    return list(old).every((value) => present.has(JSON.stringify(value)));
  };

  for (const old of list(before?.items).filter(isObject)) {
    const now = current.get(old.id);
    if (!now) {
      problems.push(`${old.id}：條目被刪掉了。不再適用的改成作廢並寫理由，不得刪除`);
      continue;
    }
    if (!kept(now.history, old.history)) problems.push(`${old.id}：history 的舊紀錄被改掉或拿掉`);
    const reasons = added(now, old);
    const need = (field, message) => {
      if (!reasons.has(field)) problems.push(`${old.id}：${message}，要新增一筆 field 是 ${field} 的 history（理由與證據）`);
    };
    if (now.content !== old.content) need('content', '內容改了');
    if (now.kind !== old.kind) need('kind', '出處性質改了');
    if (!kept(now.quotes, old.quotes)) need('quotes', '原話改了或拿掉了');
    if (now.status !== old.status && (CLOSING.includes(now.status) || [now.status, old.status].includes(PENDING))) {
      need('status', `狀態從${old.status}改成${now.status}`);
    }
    const gaps = (item) => list(item.gaps).filter(isObject).map((gap) => [gap.ticket, gap.what]);
    if (!kept(gaps(now), gaps(old))) need('gaps', '缺口被拿掉或改寫');
  }

  const top = added(data ?? {}, before ?? {});
  if (before?.report_issue !== undefined && data?.report_issue !== before.report_issue && !top.has('report_issue')) {
    problems.push('report_issue 改了，要在表的 history 寫理由與證據');
  }
  if (!kept(data?.umbrella_tickets, before?.umbrella_tickets) && !top.has('umbrella_tickets')) {
    problems.push('umbrella_tickets 少了票，要在表的 history 寫理由與證據');
  }
  return problems;
}

/** 這一行，加上它上面最近的一行導言（不含引文、清單、表格列），用來看出處有沒有寫明轉寫。 */
function transcribed(body, text) {
  const lines = body.split('\n');
  const target = normalize(text);
  const at = lines.findIndex((line) => normalize(line).includes(target));
  if (at < 0) return false;
  const lead = lines.slice(0, at).findLast((line) => line.trim() !== '' && !/^\s*([>\-*|]|\d+\.)/.test(line));
  return TRANSCRIBED.test(lines[at]) || TRANSCRIBED.test(lead ?? '');
}

/** 查 GitHub：缺口的票、出處是不是屬於寫的那張票、原話在那一則裡找不找得到。查不到的列在 unchecked。 */
export async function checkTickets(data, fetchJson, readFile = readRepoFile) {
  const problems = [];
  const unchecked = [];
  const cache = new Map();
  const get = async (path) => {
    if (!cache.has(path)) cache.set(path, fetchJson(path));
    try {
      return await cache.get(path);
    } catch (error) {
      if (error.status === 404 || error.status === 410) return null;
      throw error;
    }
  };

  /** 回傳出處那一則的本文；出處本身有問題時回傳 { problem }。 */
  async function sourceBody(source) {
    const comment = COMMENT_SOURCE.exec(source);
    if (comment) {
      const found = await get(`issues/comments/${comment[2]}`);
      if (!found) return { problem: `出處 ${source} 不存在` };
      const owner = found.issue_url?.split('/').at(-1);
      if (owner !== comment[1]) return { problem: `出處寫 ${source}，但留言 ${comment[2]} 屬於 #${owner}` };
      if ((await get(`issues/${owner}`))?.pull_request) return { problem: `出處不得指到 PR 留言：${source}` };
      return { body: found.body ?? '' };
    }
    const issue = ISSUE_SOURCE.exec(source);
    if (!issue) return { body: readFile(source) };
    const found = await get(`issues/${issue[1]}`);
    return found ? { body: found.body ?? '' } : { problem: `出處 ${source} 不存在` };
  }

  for (const item of data.items) {
    const report = (message) => problems.push(`${item.id}：${message}`);
    try {
      for (const gap of list(item.gaps)) {
        const issue = await get(`issues/${gap.ticket}`);
        const labels = list(issue?.labels).map((label) => label.name ?? label);
        if (!issue) report(`缺口「${gap.what}」的 #${gap.ticket} 不存在`);
        else if (issue.pull_request) report(`缺口「${gap.what}」的 #${gap.ticket} 是 PR，不是票`);
        else if (labels.includes('wayfinder:map')) report(`缺口「${gap.what}」的 #${gap.ticket} 是地圖，不能當缺口的票`);
        else if (issue.state === 'closed') report(`#${gap.ticket} 已關，缺口「${gap.what}」還列著`);
      }
      if (isConfirmed(item)) {
        const { source } = item.confirmed;
        const found = await sourceBody(source);
        if (found.problem) report(found.problem);
        // 排程自己的留言裡有待確認的問句，不能拿來當使用者的回覆。
        else if (found.body.includes(REPORT_MARKER) || !normalize(found.body).includes(normalize(item.confirmed.text))) {
          report(`confirmed 指的 ${source} 裡找不到使用者的回覆「${item.confirmed.text}」`);
        }
      }
      const bodies = new Map();
      for (const source of new Set([...item.sources, ...list(item.evidence).filter(isRecord)])) {
        const found = await sourceBody(source);
        if (found.problem) report(found.problem);
        else bodies.set(source, found.body.includes(REPORT_MARKER) ? '' : found.body);
      }
      for (const quote of list(item.quotes)) {
        const body = bodies.get(quote.source);
        if (body === undefined) continue; // 出處本身的問題上面已經列出
        const has = (text) => normalize(body).includes(normalize(text));
        if (!has(quote.text)) report(`原話「${quote.text}」在 ${quote.source} 裡找不到`);
        else if (quote.context && !has(quote.context)) report(`原話「${quote.text}」的提問在 ${quote.source} 裡找不到`);
        else if (quote.level === '逐字' && !body.replaceAll('\r\n', '\n').includes(quote.text)) {
          report(`原話「${quote.text}」和 ${quote.source} 的空白或標點不一樣，逐字必須照抄`);
        } else if (quote.level === '逐字' && transcribed(body, quote.text)) {
          report(`${quote.source} 寫明「${quote.text}」經過語音或簡轉繁，不能標逐字`);
        }
      }
    } catch (error) {
      unchecked.push(`${item.id}：沒有檢查（${error.status ?? error.message}）`);
    }
  }
  return { problems, unchecked };
}

const taipeiTime = (now) => now.toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16);
const HEADING = [REPORT_MARKER, '**已定事項對照表的每日檢查**', ''];
/** 排程留言最上面的兩段：要問使用者的問句，以及順便讀回的舊轉寫。 */
export function askSection(items) {
  const valid = list(items).filter((item) => isObject(item) && item.status !== '作廢');
  const questions = valid.filter(pendingReason).map((item) => {
    const date = item.date ?? item.quotes?.[0]?.date;
    const sources = list(item.sources).join('、');
    // 主控解讀不是使用者說的話，問句不得寫「你說的」。
    const ask =
      item.kind === '主控解讀'
        ? `主控 ${date} 定的是『${item.content}』（不是你說的），照這樣嗎？`
        : `你 ${date} 說的是『${item.content}』，對嗎？`;
    return `- ${item.id}：${ask}出處：${sources}`;
  });
  const readBack = valid.filter((item) => !pendingReason(item) && !isConfirmed(item) && hasTranscribedQuote(item)).map((item) => item.id);
  return [
    ...(questions.length ? ['### 等使用者一句話', '', ...questions, ''] : []),
    ...(readBack.length ? [`建議一併讀回（引文是語音或簡轉繁，不擋）：${readBack.join('、')}`, ''] : []),
  ].map((line) => line.replaceAll('@', '＠'));
}

const runLine = (runUrl) => (runUrl ? ['', `執行紀錄：${runUrl}`] : []);

/** 全部只維持一則留言。只認排程帳號自己的。 */
async function findReport(issue, fetchJson) {
  for (let page = 1; ; page += 1) {
    const comments = await fetchJson(`issues/${issue}/comments?per_page=100&page=${page}`);
    const mine = comments.find((comment) => comment.user?.login === REPORTER && comment.body?.startsWith(REPORT_MARKER));
    if (mine || comments.length < 100) return mine;
  }
}

async function writeReport(mine, issue, lines, fetchJson) {
  const body = lines.join('\n');
  if (mine) await fetchJson(`issues/comments/${mine.id}`, { body }, 'PATCH');
  else await fetchJson(`issues/${issue}/comments`, { body }, 'POST');
}

/** 開始查之前先改成檢查中：查到一半中斷或送不出結果時，不會留著舊的「通過」。回傳上一次是不是沒過。 */
export async function markRunning(issue, fetchJson, { now = new Date(), runUrl = '' } = {}) {
  const mine = await findReport(issue, fetchJson);
  const wasBad = Boolean(mine) && !/^狀態：(通過|已恢復)/m.test(mine.body);
  await writeReport(
    mine,
    issue,
    [...HEADING, `狀態：檢查中（${taipeiTime(now)} 台北時間開始）。停在這一行代表這次沒有跑完，不能當成沒問題。`, ...runLine(runUrl)],
    fetchJson,
  );
  return { wasBad };
}

/** 寫這次的結果。上一次沒過、這次全部查過且沒問題時寫「已恢復」。 */
export async function publishReport({ problems, unchecked, items }, issue, fetchJson, { now = new Date(), runUrl = '', wasBad = false } = {}) {
  const mine = await findReport(issue, fetchJson);
  const failed = problems.length + unchecked.length > 0;
  const time = `${taipeiTime(now)} 台北時間`;
  const section = (title, lines) => (lines.length ? ['', `### ${title}`, '', ...lines.map((line) => `- ${line.replaceAll('@', '＠')}`)] : []);
  const passed = wasBad ? '已恢復' : '通過';
  await writeReport(
    mine,
    issue,
    [
      ...HEADING,
      ...askSection(items),
      failed ? `狀態：未解決（${time}）` : `狀態：${passed}（${time}），這次全部查過、沒有問題。`,
      ...section('表和實際對不起來', problems),
      ...section('沒有檢查到（不能當成沒問題）', unchecked),
      ...(failed ? ['', '主控 Potato 當天告訴使用者，並開 PR 改表或把票重新打開。'] : []),
      ...runLine(runUrl),
    ],
    fetchJson,
  );
}

/** 基準是目前分支和 origin/dev 的共同祖先上的表。raw 為 null 表示那時還沒有這張表。 */
export function readBase(ref = process.env.DECISION_BASE || 'origin/dev') {
  const git = (...args) => execFileSync('git', args, { cwd: fileURLToPath(REPO_ROOT), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let commit;
  try {
    commit = git('merge-base', 'HEAD', ref).trim();
  } catch {
    return { error: `沒有和 ${ref} 比對：找不到共同祖先（先 git fetch origin dev）` };
  }
  if (git('ls-tree', '--name-only', commit, REGISTER).trim() === '') return { raw: null };
  return { raw: git('show', `${commit}:${REGISTER}`) };
}

function readRepoFile(source) {
  return fileExists(source) ? fs.readFileSync(repoUrl(source), 'utf8') : '';
}

async function githubJson(path, payload, method = payload ? 'POST' : 'GET') {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/${path}`, {
    method,
    headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw Object.assign(new Error(`GitHub 回應 ${response.status}`), { status: response.status });
  return response.json();
}

export async function run({ raw, base, tickets = false, report = false, fetchJson = githubJson, log = console.log, runUrl, required = SEED_IDS, output }) {
  const { data, problems } = parseRegister(raw);
  const issue = Number.isInteger(data?.report_issue) ? data.report_issue : FALLBACK_REPORT_ISSUE;
  let reportFailed = false;
  const attempt = async (action) => {
    try {
      return await action();
    } catch (error) {
      reportFailed = true;
      log(`沒有留言到 #${issue}：${error.status ?? error.message}`);
      return null;
    }
  };
  const before = report ? await attempt(() => markRunning(issue, fetchJson, { runUrl })) : null;

  if (data) problems.push(...checkRegister(data), ...checkSeed(data, required));
  let unchecked = [];
  if (base?.error) unchecked.push(base.error);
  else if (base?.raw && data) problems.push(...checkBaseline(data, parseRegister(base.raw).data));
  if (tickets) {
    // 表本身有錯時查票的結果不可靠，明說沒查。
    if (problems.length > 0) unchecked.push('表本身有錯，這次沒有查票與原話');
    else {
      const result = await checkTickets(data, fetchJson);
      problems.push(...result.problems);
      unchecked.push(...result.unchecked);
    }
  }
  for (const line of [...problems, ...unchecked]) log(line);
  if (report) {
    // 開頭沒標成檢查中也照樣送結果；送成功才告訴排程「已回報」，否則由排程補報。
    reportFailed = false;
    await attempt(async () => {
      await publishReport({ problems, unchecked, items: data?.items }, issue, fetchJson, { runUrl, wasBad: before?.wasBad });
      if (output) fs.appendFileSync(output, 'reported=true\n');
      log(`已更新 #${issue} 的排程留言。`);
    });
  }
  if (problems.length > 0) return 1;
  if (unchecked.length > 0 || reportFailed) {
    log('有項目沒有檢查到或沒有回報，這次的結果不能當成沒問題。');
    return 2;
  }
  const count = (status) => list(data.items).filter((item) => item.status === status).length;
  log(
    `${tickets ? '對照表、票與原話出處檢查通過。' : '對照表離線檢查通過（沒有查票）。'}另有 ${count('沒驗到')} 條標「沒驗到」、${count(PENDING)} 條${PENDING}。`,
  );
  return 0;
}

const SPEC_HEADING = /^\s*(?:#{1,6}\s*)?(?:\*\*)?主控定的/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.、)])\s+/;
const NO_LAW = '主控定，查過：'; // 法律沒有明文時用，要寫出查過的條號
const SOURCE_PREFIX = ['法：', '公告：', '範：', '判：', NO_LAW];

/** 條列結尾是不是五種來源標記之一。括號裡可以再有括號；「主控定」要寫出查過的條號。 */
function hasSourceMark(text) {
  const line = text.trim().replace(/。+$/, '');
  if (!line.endsWith('）')) return false;
  let depth = 0;
  for (let at = line.length - 1; at >= 0; at -= 1) {
    if (line[at] === '）') depth += 1;
    else if (line[at] === '（' && (depth -= 1) === 0) {
      const inside = line.slice(at + 1, -1);
      const prefix = SOURCE_PREFIX.find((value) => inside.startsWith(value));
      if (!prefix || blank(inside.slice(prefix.length))) return false;
      return prefix !== NO_LAW || CLAUSE.test(inside);
    }
  }
  return false;
}

/**
 * 規格本文「主控定的事」那一節裡，結尾沒有來源標記的條列。整條劃掉並註明已被取代的不算。
 * 回傳 { found: 有沒有那一節, missing: [{ line, text }] }。
 */
export function checkSpecSources(markdown) {
  const items = [];
  let found = false;
  let inSection = false;
  let current = null;
  for (const [index, line] of String(markdown).split(/\r?\n/).entries()) {
    if (SPEC_HEADING.test(line)) {
      found = inSection = true;
      current = null;
    } else if (!inSection || line.trim() === '') continue;
    else if (LIST_ITEM.test(line)) {
      current = { line: index + 1, text: line.replace(LIST_ITEM, '') };
      items.push(current);
    } else if (current && /^\s+/.test(line)) current.text += line.trim();
    // 標題、分隔線或下一段文字：這一節結束。導言和第一個條列之間的說明不算結束。
    else if (current || /^(#{1,6}\s|---)/.test(line)) inSection = false;
  }
  const replaced = /^~~.*~~（已被取代.*）。?$/;
  return { found, missing: items.filter(({ text }) => !replaced.test(text.trim()) && !hasSourceMark(text)) };
}

/** --spec：讀一份 Markdown，印出缺來源標記的條列。0 都有標、1 有缺、2 讀不到檔。 */
export function runSpec(file, log = console.log) {
  let markdown;
  try {
    markdown = fs.readFileSync(file, 'utf8');
  } catch (error) {
    log(`讀不到 ${file ?? '（沒有給檔案）'}：${error.code ?? error.message}`);
    return 2;
  }
  const { found, missing } = checkSpecSources(markdown);
  if (!found) log('沒有找到「主控定的事」那一節。');
  else if (missing.length === 0) log('「主控定的事」每一條都有來源標記。');
  for (const { line, text } of missing) log(`第 ${line} 行缺來源標記：${text}`);
  if (missing.length > 0) log(`結尾要寫其中一種：（法：…）（公告：…）（範：…）（判：…）（主控定，查過：第…條）`);
  return missing.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--spec')) {
  process.exitCode = runSpec(process.argv[process.argv.indexOf('--spec') + 1]);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const raw = fs.readFileSync(new URL(REGISTER, REPO_ROOT), 'utf8');
  const tickets = process.argv.includes('--tickets');
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  process.exitCode = await run({
    raw,
    // 排程在 dev 上跑，沒有可比的基準；比對放在每張 PR。
    base: tickets ? undefined : readBase(),
    tickets,
    report: process.argv.includes('--report'),
    output: process.env.GITHUB_OUTPUT,
    runUrl: GITHUB_RUN_ID ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : undefined,
  });
}
