// 活動紀錄（#665，規格 #658 S1-03、S1-04）。
// 「定案」的檢查要查這個對話做過什麼：使用者有沒有回覆、有沒有改術語表或決策紀錄。
// 紀錄與載入紀錄放同一份檔案（<session_id>.jsonl），type 是 activity，kind 是下列三種之一。
// 紀錄只有種類，不含提示、回答與檔案內容。先後以檔案裡的順序為準，不比時間。
//   user-reply：使用者親自送出的提示（不含子代理的回報、轉送的訊息）。寫入處是 skip-flow.mjs。
//   user-answer：使用者對提問工具（AskUserQuestion）的回答。寫入處是 load-recorder.mjs。
//   question-asked：主控結束回合的回覆含提問段落（S1-07，#675）。寫入處是 stop-lib.mjs 的 recordQuestionAsked，只記種類與時間。
//   doc-edit：用 Edit、Write、MultiEdit 改了術語表或決策紀錄。寫入處是 load-recorder.mjs。
import { parseCloseTarget, parseCommentTarget, pendingBodyText, pendingComment } from './atlas-checks.mjs';
import { detectIssueCreate } from './artifact-gate-lib.mjs';
import { detectCheckpoint, isOwnedFile } from './checkpoint-lib.mjs';
import { findOperations } from './command-ops.mjs';
import { RETRO_MARKER, commentOperation, startsWithMarker } from './comment-lib.mjs';
import { NO_NEW_ERROR } from './error-log-checks.mjs';
import { parseDispatch } from './dispatch-rules.mjs';
import { parseEditTarget } from './spec-edit-checks.mjs';
import { atlasCommitsAt, knowledgeBasePublish, publishedDev } from './atlas-fresh-checks.mjs';
import { parseCommitCommand } from './commit-ops.mjs';

/** 工具輸出裡留言網址的編號（gh issue comment 會印出網址）。讀不到回傳 null。 */
function commentIdOf(event) {
  const r = event?.tool_response;
  const text = typeof r === 'string' ? r : [r?.stdout, r?.output, r?.content].filter((x) => typeof x === 'string').join('\n');
  return /issuecomment-(\d+)/.exec(text ?? '')?.[1] ?? null;
}
import { digestPayload, sheetPayloadOf } from './progress-sheet.mjs';
import { issueNumbersInOutput, parseMergeTarget } from './progress-trigger.mjs';

export const REPLY_KINDS = ['user-reply', 'user-answer'];
/** 術語表與決策紀錄的負責 skill，檔案樣式取自對照表的 protectedFiles。 */
const DOC_OWNER = 'domain-modeling';

/**
 * 從 PostToolUse 事件取出活動。回傳 { kind } 或 null。
 * 限制：只認 Edit、Write、MultiEdit。用 Bash 的 sed 或重導向改檔不算。
 */
export function extractActivity(event, map, cwd = event?.cwd || process.cwd()) {
  const tool = event?.tool_name;
  // 提問工具要在使用者回答之後（PostToolUse）才算，主控送出題目那一刻不算
  if (tool === 'AskUserQuestion') return event?.hook_event_name === 'PostToolUse' ? { kind: 'user-answer' } : null;
  if (['Edit', 'Write', 'MultiEdit'].includes(tool)) {
    const file = event?.tool_input?.file_path;
    if (typeof file === 'string' && isOwnedFile(file, map, DOC_OWNER, cwd)) return { kind: 'doc-edit' };
  }
  return null;
}

/**
 * 這個指令提交的圖冊改動（#1688，S2-02）。只在執行成功之後（PostToolUse）看 commit 的內容。
 * 限制：git merge、cherry-pick、revert 產生的 commit 不算；同一個指令後半段失敗（例如提交後推送失敗）時沒有 PostToolUse，記不到；提交之後 rebase 會換編號，舊的對不到。
 */
function atlasCommitActivities(event, command, cwd) {
  if (event.hook_event_name !== 'PostToolUse') return [];
  const perDir = new Map();
  try {
    for (const op of parseCommitCommand(command, { cwd }).ops) if (op.kind === 'commit') perDir.set(op.dir, (perDir.get(op.dir) ?? 0) + 1);
  } catch {
    return [];
  }
  return [...perDir].flatMap(([dir, count]) => atlasCommitsAt(dir, count)).map((c) => ({ kind: 'atlas-commit', ...c }));
}

/**
 * 證明登記表的活動（#668，S1-06）。回傳 [{ kind, issue? }]，可以有多筆。紀錄只記種類與票號，不記內容。
 *   issue-create：開 issue。  issue-close：關票（含票號）。  decision-comment：送出以「【定案】」開頭的留言（取得到票號時含票號）。
 *   retro-comment：送出以「【回顧】」開頭的留言（#686，S2-09），含票號與留言編號（取得到時）。
 *   comment-issue：送出票的留言（含票號，R-05 #674 用它找出對話送出過留言的票）。
 *   atlas-publish：發佈知識庫，圖冊只在那裡看（S2-02，#678、#1688），含當時的 origin/dev。  atlas-commit：這個對話提交了圖冊的改動（#1688），含 commit 編號與時間。  diagram-dispatch：派工單含 diagram-design 與票號（#673），含票號與是否背景執行。  pr-merge：合併 PR（含 PR 號，取得到時，#720）。  worker-dispatch：所有派工（含派工單的票號，取得到時，#720）。  progress-update：用了更新專案進度的工具（對照表 stopChecks.progressTools）。
 * 寫入處是 load-recorder.mjs（PostToolUse，操作成功之後）。試跑用 PreToolUse 的事件，所以不看事件名稱。
 * 限制：只認 Bash 的 gh 指令。更新進度的工具只比對工具名稱，不看更新的是不是進度表。
 */
export function extractProofActivities(event, map, cwd = event?.cwd || process.cwd()) {
  const tool = event?.tool_name;
  if (typeof tool !== 'string') return [];
  // 派工單含 diagram-design 與票號（#673，R-04）。只記票號與是否背景執行，不記派工單的內容。
  if (tool === 'Agent' || tool === 'Task') {
    const input = event.tool_input;
    if (typeof input?.prompt !== 'string') return [];
    const parsed = parseDispatch(input.prompt);
    const ticket = Number.isInteger(parsed.ticket) ? { issue: parsed.ticket } : {};
    // worker-dispatch（#720）：所有派工都記，只記票號。專案進度的檢查用它判斷工人回報完成是不是產品相關。
    const dispatch = { kind: 'worker-dispatch', ...ticket };
    return parsed.skills.includes('diagram-design') && Number.isInteger(parsed.ticket) ? [{ kind: 'diagram-dispatch', issue: parsed.ticket, background: input.run_in_background === true }, dispatch] : [dispatch];
  }
  if (tool === 'Bash') {
    const command = event.tool_input?.command;
    if (typeof command !== 'string') return [];
    // 迴圈與條件裡的陳述以 do、then、else 開頭（例如 `for f in a b; do gh issue comment …; done`），先去掉再判斷（#681 試跑誤擋）
    const classify = (raw) => {
      const text = raw.replace(/^(?:do|then|else)\s+/, '');
      return detectIssueCreate(text) ? 'issue-create' : parseEditTarget(text) !== null ? 'issue-edit' : ['comment', 'close', 'merge'].includes(detectCheckpoint(text)) ? detectCheckpoint(text) : null;
    };
    let ops;
    try {
      ops = findOperations(command, classify, { cwd });
    } catch {
      return [];
    }
    const out = atlasCommitActivities(event, command, cwd);
    // 新票的票號取自工具輸出的網址（#720）。一個指令開多張票時，依先後對應。
    const created = issueNumbersInOutput(event);
    let createdCount = 0;
    for (const op of ops) {
      if (op.kind === 'issue-create') {
        const n = created[createdCount++];
        out.push(Number.isInteger(n) ? { kind: 'issue-create', issue: n } : { kind: 'issue-create' });
      } else if (op.kind === 'issue-edit') out.push({ kind: 'issue-edit', issue: parseEditTarget(op.text) });
      else if (op.kind === 'close') {
        const { number } = parseCloseTarget(op.text);
        out.push(Number.isInteger(number) ? { kind: 'issue-close', issue: number } : { kind: 'issue-close' });
      } else if (op.kind === 'merge') {
        const pr = parseMergeTarget(op.text);
        out.push(Number.isInteger(pr) ? { kind: 'pr-merge', pr } : { kind: 'pr-merge' });
      } else if (op.kind === 'comment') {
        const target = parseCommentTarget(op.text);
        if (Number.isInteger(target)) out.push({ kind: 'comment-issue', issue: target });
        const body = pendingBodyText(op);
        // 回顧留言（#686，S2-09）：留言編號取自工具輸出的網址，沒有時取自編輯留言的端點，兩者都沒有時不記編號。
        if (startsWithMarker(body, RETRO_MARKER)) {
          const commentId = commentIdOf(event) ?? commentOperation(op.text)?.commentId;
          out.push({ kind: 'retro-comment', ...(Number.isInteger(target) ? { issue: target } : {}), ...(commentId ? { commentId } : {}), ...(NO_NEW_ERROR.test(body) ? { noNewError: true } : {}) });
        }
        if (pendingComment(body)) {
          out.push(Number.isInteger(target) ? { kind: 'decision-comment', issue: target } : { kind: 'decision-comment' });
        }
      }
    }
    return out;
  }
  // 發佈知識庫（#678、#1688，S2-02）。輸出工具表裡帶 S2-02 的工具，工具輸入是知識庫的成品時記一筆，記種類與當時的 origin/dev（發佈的內容）。只補送一張圖不算。
  for (const row of map?.outputTools?.tools ?? []) {
    try {
      if (row.checks?.includes('S2-02') && new RegExp(row.match).test(tool)) {
        const kb = knowledgeBasePublish(event, { cwd });
        if (kb?.whole) {
          const dev = publishedDev(kb.page, cwd);
          return [{ kind: 'atlas-publish', ...(dev ? { dev } : {}) }];
        }
      }
    } catch {
      // 壞掉的樣式略過
    }
  }
  // 寫進度表的 update（#677，S2-01）：記下 payload 的摘要值。progress-update 照舊記。
  const written = sheetPayloadOf(event);
  const writeActivity = written ? [{ kind: 'progress-write', digest: digestPayload(written) }] : [];
  for (const pattern of map?.stopChecks?.progressTools ?? []) {
    try {
      if (new RegExp(pattern).test(tool)) return [{ kind: 'progress-update' }, ...writeActivity];
    } catch {
      // 壞掉的樣式略過
    }
  }
  return writeActivity;
}
