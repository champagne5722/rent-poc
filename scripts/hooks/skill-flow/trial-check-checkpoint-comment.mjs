// 試跑用的入口（#1270）：node scripts/hooks/skill-flow/trial-run.mjs --check scripts/hooks/skill-flow/trial-check-checkpoint-comment.mjs
// 判斷的是檢查點閘門的留言部分（decideCheckpoints）。關票、開 PR、合併不算。
// 試跑時檔案多半已經刪掉或改過，所以依序記下對話用 Write、Edit 與 Bash 寫過的內容，留言的檔案以它為準。
// 原因代號：
//   skill-not-loaded、stage-not-skippable：讀得到內文，照規則擋下。
//   body-unreadable：正式的 hook 也讀不到（變數、其他指令的輸出、同一個指令裡改寫的檔）。
// 檔案現在不在、當時可能在的留言無從判斷，不算擋下，原因是 file-gone。筆數由 summary() 回報。
// 狀態（寫過的檔、筆數）在 createCheck() 裡建立，import 時不建立，也不註冊任何事件。
import path from 'node:path';
import { decideCheckpoints, detectCheckpoint } from './checkpoint-lib.mjs';
import { findOperationsOrWhole, readExisting } from './command-ops.mjs';

/** 建一份試跑用的檢查與它的狀態。回傳 { check, stats, summary }。 */
export function createCheck() {
  const written = new Map();
  const stats = { comments: 0, 'file-gone': 0 };

  const remember = (event) => {
    const { file_path: file, content, old_string: from, new_string: to } = event.tool_input ?? {};
    if (typeof file !== 'string') return;
    const target = path.resolve(event.cwd || process.cwd(), file);
    if (event.tool_name === 'Write' && typeof content === 'string') written.set(target, content);
    if (event.tool_name === 'Edit' && typeof from === 'string' && typeof to === 'string') {
      const before = written.get(target) ?? readExisting(target);
      if (before !== '') written.set(target, before.replace(from, () => to));
    }
  };

  const check = {
    id: 'checkpoint-comment',
    evaluate(event, ctx) {
      remember(event);
      if (event?.tool_name !== 'Bash' || typeof event.tool_input?.command !== 'string') return { violation: false, reason: 'not-a-comment' };
      const cwd = event.cwd || process.cwd();
      const isComment = findOperationsOrWhole(event.tool_input.command, detectCheckpoint, { cwd, written: new Map(written) }).some((op) => op.kind === 'comment');
      if (isComment) stats.comments += 1;
      const judge = (readFile, files) =>
        decideCheckpoints(event, ctx.map, { hasLoaded: ctx.hasLoaded, loadUnreadable: ctx.loadUnreadable, readFile, written: files }).find((r) => r.checkpoint === 'comment' && r.action === 'block');
      const blocked = judge(undefined, new Map(written));
      // 任何檔案都讀得到時就不擋：原因只是檔案現在不在
      if (blocked?.reason === 'body-unreadable' && !judge(() => '{"body":"x"}', new Map(written))) {
        stats['file-gone'] += 1;
        return { violation: false, reason: 'file-gone' };
      }
      findOperationsOrWhole(event.tool_input.command, () => null, { cwd, written });
      for (const [file, text] of written) if (text === null) written.delete(file);
      return blocked ? { violation: true, reason: blocked.reason, message: blocked.message } : { violation: false, reason: isComment ? 'comment-ok' : 'not-a-comment' };
    },
  };

  return { check, stats, summary: () => `留言指令 ${stats.comments} 筆，其中檔案已不在、無從判斷 ${stats['file-gone']} 筆` };
}
