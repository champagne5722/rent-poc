// 寫入匿名使用紀錄（#824）。只能經定義者函式新增，應用程式的角色讀不到（migration 0130_listings）。
// 紀錄只用來看趨勢，所以寫入失敗不影響畫面與原本的動作，這一筆不補。
import { withTx } from '../pg/database';
import { keepTxWrites } from '../pg/with-tx';
import type { UsageInput } from './events';

async function record(event: string, detail: string | null, visit: string | null): Promise<void> {
  try {
    await withTx({ kind: 'control' }, async (tx) => {
      await tx.query('SELECT control.record_front_usage($1, $2, $3)', [event, detail, visit]);
      // 保留寫入（#1720）：發布被擋下時，請求回 409，這一筆記的就是被擋下的原因
      keepTxWrites('匿名使用紀錄記的是事件本身，包括「發布被擋下」與原因的代碼（#824）。它不是被拒絕的操作的一部分', ['control.front_usage_events']);
    });
  } catch (error) {
    console.error('匿名使用紀錄寫入失敗', error instanceof Error ? error.message : error);
  }
}

export const recordFrontUsage = (input: UsageInput): Promise<void> => record(input.event, input.source, input.visit);

/** 刊登者按下發布的結果：成功記 ok，被擋下記原因的代碼。不記是誰、哪一筆刊登。其他回應（沒有登入、找不到）不記。 */
export async function recordPublishResult(response: Response): Promise<void> {
  if (response.ok) return record('publish_result', 'ok', null);
  if (response.status !== 409) return;
  const body = (await response.clone().json().catch(() => null)) as { code?: unknown } | null;
  await record('publish_result', typeof body?.code === 'string' ? body.code : 'other', null);
}
