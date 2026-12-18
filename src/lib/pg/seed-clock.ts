import type { Tx } from './with-tx';

// 種子的時鐘（#856）。示範資料要寫過去的時間，資料庫只對種子的身分（session_user 是 demo_seeder）放行。
//
// 兩種用法：
// 1. 函式收 p_now：呼叫端直接傳過去的時間。網站的身分傳過去的時間會被擋（control.clock_ok），種子的身分不受限。
// 2. 函式沒有時間參數、在讀取當下判定（例如申請接受 30 天後失效，registry.request_valid_for_unit）：
//    種子在交易內呼叫 setSeedClock，資料庫的 control.clock_now() 就回這個時間。
//    網站的身分呼叫它不會有任何效果：control.clock_now() 只對種子的身分讀這個設定。
//
// 設定只在目前的交易內有效（set_config 的 local 參數），交易結束就消失，連線池重用時不會外洩給下一個請求。
// 種子用的連線是 demo_seeder 登入的連線，設定方式與環境變數見 docs/data-model.md「時間的規則」。

/**
 * 在目前的交易內把資料庫的「現在」撥到 at。傳 null 是撥回資料庫時間。
 * 撥到某個時間時，種子的身分在稽核鏈記一筆 demo_seed.write（kind 是 seed.clock，記撥到的時間與實際的 clock_timestamp()），
 * 讓「在回溯時鐘下做出的寫入」（讀取當下判定的規則，例如申請失效）可以追溯。其他身分撥了也沒有效果，不記。
 */
export async function setSeedClock(tx: Tx, at: Date | null): Promise<void> {
  await tx.query(`SELECT set_config('app.clock_at', $1, true)`, [at === null ? '' : at.toISOString()]);
  if (at !== null) await tx.query('SELECT control.note_demo_write($1, $2)', ['seed.clock', at.toISOString()]);
}
