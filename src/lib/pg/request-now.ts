import { withTx } from './database';
import { dbNow } from './clock';

/**
 * 請求當下的「現在」，由資料庫取（control.clock_now()）。route 要把時間傳給資料庫函式或寫入欄位時用它，不用 `new Date()`：
 * 資料庫只收自己時間前後 5 分鐘內的值（#856，ADR-0115），應用伺服器與資料庫的時鐘有差時，應用伺服器的時間會被擋。
 * 只讀一次時間，不帶組織脈絡（control 交易）。
 */
export function requestNow(): Promise<Date> {
  return withTx({ kind: 'control' }, (tx) => dbNow(tx));
}
