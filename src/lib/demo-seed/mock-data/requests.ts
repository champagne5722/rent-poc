import type { AccountEmail, OrgCode, PartyCode, PropertyCode, RequestCode } from './codes';
import type { SpecDate } from './dates';

// 申請（規格 3.4）：收件裡的委託管理申請與住宅包租申請。
// 委託租賃不經申請，直接建立案件（規格第 6 節第 4 項；ADR-0106「不定的事」）。
// 日期欄除了 RQ-06 的「2026-02」之外，規格沒有給，這裡補成不讓健康度訊號誤觸發的值。

export type RequestKind = 'management' | 'master_lease';
export type RequestStatus = 'pending_operator' | 'accepted' | 'completed' | 'rejected' | 'awaiting_owner_confirm';

export interface RequestRec {
  code: RequestCode;
  kind: RequestKind;
  /** 送出申請的組織；代辦申請是管理方。 */
  submittedBy: OrgCode;
  /** 屋主組織；代辦給未成立組織的屋主時為 null。 */
  ownerOrg: OrgCode | null;
  proxyFor?: PartyCode;
  to: OrgCode;
  /** 標的；代傳謄本、物件未成立時為空。 */
  properties: readonly PropertyCode[];
  status: RequestStatus;
  submittedOn: SpecDate;
  decidedOn?: SpecDate;
  rejectionReason?: string;
  assignee?: AccountEmail;
  note: string;
}

export const REQUESTS = [
  { code: 'RQ-01', kind: 'management', submittedBy: 'OW-LIN', ownerOrg: 'OW-LIN', to: 'A', properties: ['RE-02'], status: 'pending_operator', submittedOn: '2026-12-12', note: '示範資料' },
  { code: 'RQ-02', kind: 'master_lease', submittedBy: 'OW-HAOJU', ownerOrg: 'OW-HAOJU', to: 'B', properties: ['RE-18'], status: 'pending_operator', submittedOn: '2026-12-13', note: '示範資料' },
  { code: 'RQ-03', kind: 'management', submittedBy: 'E', ownerOrg: 'OW-LEE', proxyFor: 'PT-LEE', to: 'E', properties: ['RE-14'], status: 'completed', submittedOn: '2026-12-14', decidedOn: '2026-12-16', assignee: 'e.partner1@example.com', note: '示範資料' },
  { code: 'RQ-04', kind: 'management', submittedBy: 'OW-HUANG', ownerOrg: 'OW-HUANG', to: 'A', properties: ['RE-15'], status: 'accepted', submittedOn: '2026-12-13', decidedOn: '2026-12-14', note: '示範資料' },
  { code: 'RQ-05', kind: 'master_lease', submittedBy: 'OW-HAOJU', ownerOrg: 'OW-HAOJU', to: 'B', properties: ['RE-11', 'RE-12', 'RE-13'], status: 'accepted', submittedOn: '2026-12-08', decidedOn: '2026-12-10', note: '示範資料' },
  { code: 'RQ-06', kind: 'management', submittedBy: 'OW-WANG', ownerOrg: 'OW-WANG', to: 'E', properties: ['RE-07'], status: 'rejected', submittedOn: '2026-02-03', decidedOn: '2026-02-10', rejectionReason: '業務量已滿', note: '示範資料' },
  { code: 'RQ-07', kind: 'management', submittedBy: 'E', ownerOrg: null, proxyFor: 'PT-LUO-XIONG', to: 'E', properties: [], status: 'awaiting_owner_confirm', submittedOn: '2026-12-15', assignee: 'e.partner1@example.com', note: '示範資料' },
] as const satisfies readonly RequestRec[];
