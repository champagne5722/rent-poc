import type { OrgTx } from '../pg/with-tx';
import type { SigningSubject } from './provider';
import { findSignTask, toSigningProgress, type SigningProgress } from './sign-task-store';

/**
 * 在呼叫端已經開好的組織交易裡讀簽署進度。
 * 一般的 `signing.getProgress` 用目前請求的組織開自己的交易，案件成員（別的組織的人）讀不到主辦組織的簽署任務。
 * 案件成員的交易（`withCaseMemberTx`）已經把 `app.org_id` 切到案件所在的組織，簽署任務與簽署人由這個函式讀。
 * 只讀資料庫，沒有外部呼叫。
 */
export async function readSigningProgressInTx(tx: OrgTx, subject: SigningSubject): Promise<SigningProgress | null> {
  const task = await findSignTask(tx, subject);
  return task ? toSigningProgress(task) : null;
}
