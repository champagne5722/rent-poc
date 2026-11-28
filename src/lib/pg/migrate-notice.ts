// 把資料庫的 NOTICE 與 WARNING 轉成一行文字，標出它來自哪一個 migration 檔（MIL-234）。
// 資料轉換的 migration 用 RAISE NOTICE 印出各類的筆數，scripts/migrate.mjs 把它們印到標準輸出。
// 這個檔案只能 import node 內建模組，scripts/migrate.mjs 會直接執行它。

/** pg 的 Client 在 `notice` 事件給的物件，只用到這兩個欄位。 */
export interface PgNoticeLike {
  severity?: string;
  message?: string;
}

// 只印這兩個等級。INFO 由伺服器無條件送出，DEBUG 與 LOG 預設不會送到用戶端
const PRINTED_SEVERITIES = new Set(['NOTICE', 'WARNING']);

/** 還沒有任何 migration 開始時的標籤（例如建立紀錄表時的 NOTICE）。 */
export const RUNNER_LABEL = 'migrate';

/**
 * 回傳 `[檔名] NOTICE: 文字`，其他等級回傳 null。
 * 訊息內的換行收成一個空白：一則 NOTICE 一行，也讓行首不會出現 GitHub Actions 的 `::` 指令。
 */
export function formatMigrationNotice(file: string | null, notice: PgNoticeLike): string | null {
  const severity = (notice.severity ?? '').toUpperCase();
  if (!PRINTED_SEVERITIES.has(severity)) return null;
  const text = (notice.message ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  return `[${file ?? RUNNER_LABEL}] ${severity}: ${text}`;
}

/** 接在 `client.on('notice', printer.onNotice)` 與 migrate 的 `onStart` 上。 */
export function createNoticePrinter(print: (line: string) => void) {
  let current: string | null = null;
  return {
    onStart(file: string) {
      current = file;
    },
    onNotice(notice: PgNoticeLike) {
      const line = formatMigrationNotice(current, notice);
      if (line !== null) print(line);
    },
  };
}
