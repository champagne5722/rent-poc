// 屋主讀已簽包租合約的入口條件（MIL-211 畫面段甲）。純函式，client 與 server 都能引用。
// 這裡只決定畫面要不要顯示連結。GET /api/cases/[id]/master-lease-contract 另有授權，讀不到的一切情況都回 404。

export interface MasterLeaseDownloadCaseInput {
  caseKind: string;
  /** 目前的組織是案件的主辦組織。包租案件的主辦組織是包租業者，用合約頁下載，不走這個入口。 */
  isHost: boolean;
}

export interface MasterLeaseDownloadRowInput {
  isCurrent: boolean;
  status: string;
}

/** 合約卡要不要多一欄「已簽合約」：包租案件，而且是屋主這一側（非主辦組織）。 */
export function showMasterLeaseDownloadColumn(input: MasterLeaseDownloadCaseInput): boolean {
  return input.caseKind === 'master_lease' && !input.isHost;
}

/** 這一列有沒有連結：目前的合約，而且已簽署完成。草稿與簽署中不給。 */
export function masterLeaseDownloadAvailable(row: MasterLeaseDownloadRowInput): boolean {
  return row.isCurrent && row.status === 'completed';
}

export const masterLeaseDownloadUrl = (caseId: string) => `/api/cases/${caseId}/master-lease-contract`;
