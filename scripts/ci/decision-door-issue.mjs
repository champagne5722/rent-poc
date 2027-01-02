// 票開立或編輯時，拿標題與本文和已定事項對照表比對，貼標籤並維持一則留言（.github/workflows/decision-door.yml）。
// 票的內容是外部輸入：只當資料讀，不拼進指令；留言只引用這張票自己的句子與對照表的內容。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as registerModule from './decision-register.mjs';
import { compareIssue, explain, findComment, LABEL, MARKER, REGISTER, WAYS_OUT } from './decision-door.mjs';

const MAX_ROWS = 30; // 一則留言有長度上限，列不完的寫出還有幾處
const MAX_TEXT = 200;
const SPEC = /^#+\s*(problem statement|user stories)/im; // to-spec 寫出來的規格都有這兩段

/** 票的句子放進行內程式碼：不會通知人、不會變成連結或圖片，也關不掉外層的格式。 */
const quoted = (text) => {
  const flat = text.replace(/[\s`]+/g, ' ').trim();
  return `\`${flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT)}…` : flat}\``;
};

/** 規格票缺來源標記的條列。工作單 E 的 checkSpecSources 併入後才有；約定是收本文、回傳文字清單。 */
export function missingSources(body, check = registerModule.checkSpecSources) {
  return check && SPEC.test(body ?? '') ? check(body) : [];
}

export function commentBody({ conflicts, touched, missing, register }) {
  const rows = explain(conflicts);
  if (rows.length === 0 && missing.length === 0) return `${MARKER}\n**開工前對表：已解決**\n\n這張票現在沒有和已定事項相反的句子，標籤 \`${LABEL}\` 已拿掉。程式只比對固定的寫法，不代表一定沒有。`;
  const out = [MARKER];
  if (rows.length > 0) {
    out.push(`**開工前對表：有 ${rows.length} 句和已定事項相反，改好之前不得開工**`, '');
    for (const { place, sentence, against } of rows.slice(0, MAX_ROWS)) out.push(`- ${place}：${quoted(sentence)}`, ...against.map((line) => `  - ${line}`));
    if (rows.length > MAX_ROWS) out.push(`- 還有 ${rows.length - MAX_ROWS} 句沒有列出。`);
    out.push('', '三條出路，選一條：', '', ...WAYS_OUT.map((way, index) => `${index + 1}. ${way}`), '', '改完本文會自動重新比對。');
  }
  if (missing.length > 0) out.push('', '**規格裡缺來源標記的條列**', '', ...missing.slice(0, MAX_ROWS).map((line) => `- ${quoted(line)}`));
  if (touched.size > 0) {
    out.push('', '**這張碰到的已定事項**（不算相反，做的時候要守住）', '');
    for (const id of touched.keys()) out.push(`- ${id}「${register.items.find((item) => item.id === id).content}」`);
  }
  return out.join('\n');
}

/** 讀票現在的內容再比對，不用事件裡的舊內容：連續編輯時，最後一次執行一定對到最新的本文。 */
export async function syncIssue({ number, register, api, check }) {
  const issue = await api(`issues/${number}`);
  if (issue.pull_request) return { skipped: true };
  const { conflicts, touched } = compareIssue({ register, title: issue.title, body: issue.body, number });
  const missing = missingSources(issue.body, check);
  const mine = await findComment(number, api);
  const labelled = issue.labels.some((label) => label.name === LABEL);
  if (conflicts.length + missing.length > 0 || mine) {
    const body = commentBody({ conflicts, touched, missing, register });
    if (!mine) await api(`issues/${number}/comments`, { body }, 'POST');
    else if (mine.body !== body) await api(`issues/comments/${mine.id}`, { body }, 'PATCH');
  }
  // 留言先寫好再貼標籤：開工的關看到標籤時，一定找得到留言。
  if (conflicts.length > 0 && !labelled) await api(`issues/${number}/labels`, { labels: [LABEL] }, 'POST');
  if (conflicts.length === 0 && labelled) await api(`issues/${number}/labels/${LABEL}`, undefined, 'DELETE');
  return { conflicts: conflicts.length, missing: missing.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const number = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).issue?.number;
  if (!Number.isInteger(number)) throw new Error('事件裡沒有票號');
  const register = registerModule.parseRegister(fs.readFileSync(new URL(`../../${REGISTER}`, import.meta.url), 'utf8')).data;
  // 執行紀錄只印數字，不印票的內容。
  console.log(`#${number}`, JSON.stringify(await syncIssue({ number, register, api: registerModule.githubJson })));
}
