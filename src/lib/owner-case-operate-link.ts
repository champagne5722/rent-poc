// 屋主端唯讀案件頁的「前往操作」連結（MIL-268）。純函式，client 與 server 都能引用。
// 屋主端的案件頁（/owner/cases/[id]）固定唯讀。屋主的組織是這個案件的主辦組織時（自管租賃），
// 點交、退租與結算要到後台的案件頁（/cases/[id]）操作。這裡只決定連結要不要顯示，後台頁自己另有授權。

export const OWNER_CASE_OPERATE_LABEL = '前往操作';

export interface OwnerCaseOperateInput {
  caseId: string;
  /** 目前畫面是唯讀版本（屋主端的案件頁）。 */
  readOnly: boolean;
  /** 目前的組織是案件的主辦組織。 */
  isHost: boolean;
}

export function ownerCaseOperateLink(input: OwnerCaseOperateInput): { href: string; label: string } | null {
  if (!input.readOnly || !input.isHost) return null;
  return { href: `/cases/${input.caseId}`, label: OWNER_CASE_OPERATE_LABEL };
}
