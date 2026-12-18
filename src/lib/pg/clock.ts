import type { Tx } from './with-tx';

// 帶入時間的寫入入口（#856，ADR-0115）。
// lib 函式收呼叫端注入的時間（now 或 at）。直接寫表的路徑（案件事件、簽署事件、營運端員工）沒有資料庫函式把關，
// 所以進場先呼叫 assertClock：網站的身分（app_rw）傳與資料庫時間差超過 300 秒的值會被資料庫擋下（22023），
// 種子的身分（demo_seeder）放行，而且在稽核鏈寫一筆「示範資料寫入」，記下實際寫入的時間與帶入的時間。
// kind 是這一類寫入的名稱，進稽核事件。不放個資。

export async function assertClock(tx: Tx, kind: string, at: Date): Promise<void> {
  await tx.query('SELECT control.require_clock_w($1, $2)', [at.toISOString(), kind]);
}
