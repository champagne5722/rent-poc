// R-02（#671）：提案、定案與含提問的留言必須有「依據」段。規格 #658。
// 三種留言：以「【定案】」開頭、以「提案」開頭、含提問（以「Q」加數字開頭的段落，R-05 的定義）。
// 程式只查三件事：有「依據」段、段內引用的 Matt 的檔讀過全文（R-01）、寫「Matt 沒有規定」時列出查過的檔名。
// 內容對不對由使用者看。不依賴 Claude Code：輸入事件，輸出判斷。
import os from 'node:os';
import { commentBodyHead, detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { FINAL_MARKER } from './final-comment-checks.mjs';
import { fullyReadKeys, isCommentCommand, mattSkillFiles, mentionedMattFiles } from './matt-files.mjs';

export const CHECK_ID = 'R-02';
const EXPLAIN = '整個指令沒有執行，同一個指令裡寫檔的部分也沒有執行。補上之後必須整個指令重做。';

const PROPOSAL_HEAD = /^\s*(?:#{1,6}\s+)?(?:\*\*)?(?:【提案】|提案(?=\s*(?:\*\*)?(?:[:：]|$|\n)))/;
// 提問只認兩種開頭：粗體 **Q1，或標題 # 加 Q1（標題後可再加粗）。不加粗、不是標題的行首 Q 加數字是引用（#674 試跑的誤擋）。
const QUESTION_LINE = /^\s*(?:#{1,6}\s+(?:\*\*)?|\*\*)Q\d+(?![A-Za-z0-9])/m;
const QUESTION_LINE_ONE = new RegExp(QUESTION_LINE.source);
const BASIS_HEADING = /^\s*(?:#{1,6}\s+)?(?:\*\*)?依據(?:\*\*)?(?:\s*[:：]\s*(?:\*\*)?(.*))?$/;
const NEXT_SECTION = /^\s*(?:#{1,6}\s|\*\*[^*]+\*\*)/;
const NO_RULE = /Matt\s*沒有規定/;
const MD_NAME = /[A-Za-z0-9_.\/-]*[A-Za-z0-9_-]\.md(?![A-Za-z0-9_.-])/g;

/** 這一行是不是提問段落的開頭。清單項目 `- Q3 照建議` 不算。R-05（#674）共用這個判斷。 */
export const isQuestionLine = (line) => QUESTION_LINE_ONE.test(String(line));

/** 全文裡每一個提問段落：從提問開頭的那一行起，到空行、下一個提問或標題之前。R-05（#674）共用。 */
export function questionParagraphs(text) {
  const out = [];
  let cur = null;
  for (const line of String(text).split('\n')) {
    if (isQuestionLine(line)) {
      if (cur) out.push(cur.join('\n'));
      cur = [line];
    } else if (cur && line.trim() !== '' && !/^\s*#{1,6}\s/.test(line)) cur.push(line);
    else if (cur) {
      out.push(cur.join('\n'));
      cur = null;
    }
  }
  if (cur) out.push(cur.join('\n'));
  return out;
}

/** 留言屬於哪幾種：['定案', '提案', '提問'] 的子集。 */
export function commentKinds(body) {
  const kinds = [];
  if (body.startsWith(FINAL_MARKER)) kinds.push('定案');
  if (PROPOSAL_HEAD.test(body)) kinds.push('提案');
  if (QUESTION_LINE.test(body)) kinds.push('提問');
  return kinds;
}

/** 「依據」段全文。標題、粗體標籤與「依據：」同行寫法都認。沒有這一段回傳 null。 */
export function basisSection(body) {
  const lines = String(body).split('\n');
  const i = lines.findIndex((l) => BASIS_HEADING.test(l));
  if (i < 0) return null;
  const parts = [lines[i].match(BASIS_HEADING)[1] ?? ''];
  for (const line of lines.slice(i + 1)) {
    if (NEXT_SECTION.test(line)) break;
    parts.push(line);
  }
  return parts.join('\n').trim();
}

/** 這次工具呼叫裡每則留言的全文。內文讀不到的留言無從判斷，不算。 */
export function commentBodies(event) {
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || typeof command !== 'string') return [];
  const cwd = event.cwd || process.cwd();
  let ops;
  try {
    ops = findOperations(command, detectCheckpoint, { cwd });
  } catch {
    const kind = detectCheckpoint(command);
    ops = kind ? [{ kind, text: command, heredoc: null, cwd, written: new Map() }] : [];
  }
  return ops
    .filter((op) => op.kind === 'comment')
    .map((op) => commentBodyHead(op.text, { cwd: op.cwd, heredoc: op.heredoc, written: op.written, limit: Infinity }))
    .filter((b) => typeof b === 'string');
}

/** 對一則留言判斷。回傳 { violation, reason, message? }。 */
function judge(body, ctx, event) {
  const kinds = commentKinds(body);
  if (kinds.length === 0) return { violation: false, reason: 'not-covered' };
  const section = basisSection(body);
  if (section === null || section === '') {
    return {
      violation: true,
      reason: 'no-basis-section',
      message: [
        `留言被擋下（R-02）：這則${kinds.join('、')}留言${section === null ? '沒有' : '的'}「依據」段${section === null ? '' : '是空的'}。`,
        '缺少：一段標題是「依據」的內容（例如 `## 依據`）。',
        '補法：在留言加上這一段，分開寫出哪些照 Matt 的檔（寫檔名，例如 `ask-matt/SKILL.md`），哪些是主控自己加的。',
        '查過 Matt 的檔而他沒有規定時，寫「Matt 沒有規定」，並在同一段列出查過的檔名。',
        EXPLAIN,
      ].join('\n'),
    };
  }
  if (NO_RULE.test(section) && !(section.match(MD_NAME) ?? []).length) {
    return {
      violation: true,
      reason: 'no-searched-files',
      message: [
        '留言被擋下（R-02）：「依據」段寫了「Matt 沒有規定」，但同一段沒有列出查過的檔名。',
        '缺少：一個以上查過的檔名（例如 `ask-matt/SKILL.md`）。',
        '補法：先讀 Matt 相關的檔，再把查過的檔名寫在同一段。沒有查過就不要寫「Matt 沒有規定」。',
        EXPLAIN,
      ].join('\n'),
    };
  }
  const home = ctx?.env?.SKILL_FLOW_HOME || os.homedir();
  const mentioned = mentionedMattFiles(section, mattSkillFiles(home));
  if (mentioned.length === 0) return { violation: false, reason: 'basis-ok' };
  const { keys, unreadable } = fullyReadKeys(ctx.logDir, event);
  if (unreadable) return { violation: false, reason: 'load-log-unreadable' };
  const missing = mentioned.filter((k) => !keys.has(k));
  if (missing.length === 0) return { violation: false, reason: 'basis-ok' };
  return {
    violation: true,
    reason: 'basis-matt-file-not-read-in-full',
    message: [
      `留言被擋下（R-02）：「依據」段提到 Matt 的檔，但這個對話還沒讀過它們的全文。缺：${missing.join('、')}。`,
      '補法：用 Read 工具讀每個缺的檔，從頭讀到尾，不帶 offset 與 limit。使用者用斜線指令啟動那個 skill，也算讀過 SKILL.md 的全文。',
      '用 cat、head、sed 讀片段，或 Read 只讀一部分，都不算。',
      EXPLAIN,
    ].join('\n'),
  };
}

/** R-02 的判斷函式：{ id, evaluate }，與 runCheck、trial-run 收的檢查相同。 */
const check = {
  id: CHECK_ID,
  evaluate(event, ctx) {
    if (!isCommentCommand(event)) return { violation: false, reason: 'not-a-comment' };
    const bodies = commentBodies(event);
    if (bodies.length === 0) return { violation: false, reason: 'body-unreadable' };
    let last = { violation: false, reason: 'not-covered' };
    for (const body of bodies) {
      last = judge(body, ctx, event);
      if (last.violation) return last;
    }
    return last;
  },
};

export default check;
