// 存檔後重讀承租人 Email（#1281、#1268）。案件成員更正過 Email 時，後端存檔會把草稿的 Email 換成更正後的值，
// 畫面若仍留著使用者填的舊值並寫「已儲存」，就和資料庫不一致。純函式：回傳要換成的值與說明，不必換回 null。

export interface TenantEmailReadback {
  email: string;
  notice: string;
}

export const tenantEmailCorrectedNotice = (email: string): string => `這位承租人的 Email 已在案件更正成 ${email}。要改，請到案件的案件成員更正。`;

/**
 * @param sent 這次存檔送出的 Email。
 * @param readback 存檔後重讀到的 Email；讀不到是 undefined。
 * @param current 畫面現在的 Email。和送出的不同代表使用者又改了，不蓋掉。
 */
export function tenantEmailReadback({ sent, readback, current }: { sent: string; readback: string | undefined; current: string }): TenantEmailReadback | null {
  if (!readback || readback === sent || current !== sent) return null;
  return { email: readback, notice: tenantEmailCorrectedNotice(readback) };
}
