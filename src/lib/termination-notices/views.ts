import type { TerminationNotice } from './read';

// 終止通知送出去的欄位（#1603）。純函式。

/** 契約另一方、屋主與承租人看得到的欄位：誰通知、種類、日期與原因。不含證明檔、記錄人與更正的過程。 */
export const publicNotice = (n: TerminationNotice) => ({
  id: n.id,
  givenBy: n.givenBy,
  basis: n.basis,
  cause: n.cause,
  noticedOn: n.noticedOn,
  servedOn: n.servedOn,
  method: n.method,
  terminationDate: n.terminationDate,
  reason: n.reason,
});

/** 能更正的屋主另外看得到的欄位，更正要整筆重填。檔名只給自己附的那一份，別人附的證明檔讀不到。 */
export const recorderNotice = (n: TerminationNotice, partyId: string) => ({
  ...publicNotice(n),
  demandNoticedOn: n.demandNoticedOn,
  demandDeadlineOn: n.demandDeadlineOn,
  evidenceName: n.recordedByPartyId === partyId ? n.evidenceName : null,
});

/** 主辦組織看得到的欄位。證明檔只給有沒有與檔名，記錄人不給編號。 */
export const hostNotice = (n: TerminationNotice) => ({
  ...publicNotice(n),
  demandNoticedOn: n.demandNoticedOn,
  demandDeadlineOn: n.demandDeadlineOn,
  evidenceName: n.evidenceName,
  correctsNoticeId: n.correctsNoticeId,
  correctionReason: n.correctionReason,
  recordedAt: n.recordedAt,
});
