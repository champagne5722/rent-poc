import type { RequestKind } from '../../case-model';
import type { AccountEmail, OrgCode, PartyCode, PropertyCode, RequestCode } from './codes';
import type { SpecDate } from './dates';

// 申請（規格 3.4）：收件裡的委託管理申請與住宅包租申請。
// 委託租賃也從申請開始（2026-12-18 對齊資料模型：`registry.mandate_requests.kind` 有 `letting_mandate`）。
// RQ-08 起是對齊補的申請：進行中、已到期與簽署中的案件，都有一筆已接受的申請；已接受的申請不在收件。
// 日期欄除了 RQ-06 的「2026-02」之外，規格沒有給，這裡補成不讓健康度訊號誤觸發的值。

export type { RequestKind };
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
  { code: 'RQ-08', kind: 'management', submittedBy: 'OW-WANG', ownerOrg: 'OW-WANG', to: 'A', properties: ['RE-08'], status: 'accepted', submittedOn: '2026-12-08', decidedOn: '2026-12-10', note: '示範資料' },
  { code: 'RQ-09', kind: 'management', submittedBy: 'OW-CHANG', ownerOrg: 'OW-CHANG', to: 'A', properties: ['RE-16'], status: 'accepted', submittedOn: '2026-12-10', decidedOn: '2026-12-12', note: '示範資料' },
  { code: 'RQ-10', kind: 'management', submittedBy: 'OW-WANG', ownerOrg: 'OW-WANG', to: 'A', properties: ['RE-07'], status: 'accepted', submittedOn: '2026-02-27', decidedOn: '2026-03-01', note: '示範資料' },
  { code: 'RQ-11', kind: 'management', submittedBy: 'OW-CHEN', ownerOrg: 'OW-CHEN', to: 'D', properties: ['RE-03'], status: 'accepted', submittedOn: '2025-11-13', decidedOn: '2025-11-15', note: '示範資料' },
  { code: 'RQ-12', kind: 'management', submittedBy: 'OW-CHEN', ownerOrg: 'OW-CHEN', to: 'A', properties: ['RE-05'], status: 'accepted', submittedOn: '2026-09-29', decidedOn: '2026-10-01', note: '示範資料' },
  { code: 'RQ-13', kind: 'management', submittedBy: 'OW-LIN', ownerOrg: 'OW-LIN', to: 'A', properties: ['RE-01'], status: 'accepted', submittedOn: '2024-08-08', decidedOn: '2024-08-10', note: '示範資料' },
  { code: 'RQ-14', kind: 'management', submittedBy: 'OW-HUANG', ownerOrg: 'OW-HUANG', to: 'E', properties: ['RE-06'], status: 'accepted', submittedOn: '2025-02-27', decidedOn: '2025-03-01', note: '示範資料' },
  { code: 'RQ-15', kind: 'master_lease', submittedBy: 'OW-CHANG', ownerOrg: 'OW-CHANG', to: 'B', properties: ['RE-09'], status: 'accepted', submittedOn: '2026-12-13', decidedOn: '2026-12-15', note: '示範資料' },
  { code: 'RQ-16', kind: 'master_lease', submittedBy: 'OW-HAOJU', ownerOrg: 'OW-HAOJU', to: 'B', properties: ['RE-10'], status: 'accepted', submittedOn: '2026-11-08', decidedOn: '2026-11-10', note: '示範資料' },
  { code: 'RQ-17', kind: 'master_lease', submittedBy: 'OW-HAOJU', ownerOrg: 'OW-HAOJU', to: 'B', properties: ['RE-10'], status: 'accepted', submittedOn: '2023-11-13', decidedOn: '2023-11-15', note: '示範資料' },
  { code: 'RQ-18', kind: 'letting_mandate', submittedBy: 'OW-WANG', ownerOrg: 'OW-WANG', to: 'C', properties: ['RE-08'], status: 'accepted', submittedOn: '2026-12-14', decidedOn: '2026-12-16', note: '示範資料' },
  { code: 'RQ-19', kind: 'letting_mandate', submittedBy: 'OW-HUANG', ownerOrg: 'OW-HUANG', to: 'C', properties: ['RE-15'], status: 'accepted', submittedOn: '2026-12-12', decidedOn: '2026-12-14', note: '示範資料' },
  { code: 'RQ-20', kind: 'letting_mandate', submittedBy: 'OW-CHANG', ownerOrg: 'OW-CHANG', to: 'C', properties: ['RE-16'], status: 'accepted', submittedOn: '2026-12-10', decidedOn: '2026-12-12', note: '示範資料' },
  { code: 'RQ-21', kind: 'letting_mandate', submittedBy: 'OW-LIN', ownerOrg: 'OW-LIN', to: 'D', properties: ['RE-17'], status: 'accepted', submittedOn: '2026-12-08', decidedOn: '2026-12-10', note: '示範資料' },
  { code: 'RQ-22', kind: 'letting_mandate', submittedBy: 'OW-HUANG', ownerOrg: 'OW-HUANG', to: 'C', properties: ['RE-06'], status: 'accepted', submittedOn: '2026-08-08', decidedOn: '2026-08-10', note: '示範資料' },
  { code: 'RQ-23', kind: 'letting_mandate', submittedBy: 'OW-CHEN', ownerOrg: 'OW-CHEN', to: 'D', properties: ['RE-03'], status: 'accepted', submittedOn: '2026-11-23', decidedOn: '2026-11-25', note: '示範資料' },
  { code: 'RQ-24', kind: 'letting_mandate', submittedBy: 'OW-CHEN', ownerOrg: 'OW-CHEN', to: 'C', properties: ['RE-05'], status: 'accepted', submittedOn: '2026-08-23', decidedOn: '2026-08-25', note: '示範資料' },
  { code: 'RQ-25', kind: 'letting_mandate', submittedBy: 'OW-CHEN', ownerOrg: 'OW-CHEN', to: 'D', properties: ['RE-03'], status: 'accepted', submittedOn: '2025-11-18', decidedOn: '2025-11-20', note: '示範資料' },
  { code: 'RQ-26', kind: 'letting_mandate', submittedBy: 'OW-WANG', ownerOrg: 'OW-WANG', to: 'C', properties: ['RE-07'], status: 'accepted', submittedOn: '2025-11-23', decidedOn: '2025-11-25', note: '示範資料' },
] as const satisfies readonly RequestRec[];
