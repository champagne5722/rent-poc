import type { CaseCode, MovableCode, OrgCode, RepairCode } from './codes';
import type { SpecDate } from './dates';

// 修繕紀錄（規格 3.4）。回報與處理是兩個節點（ADR-0100 決議 5、6）：
// 處理由出租人或主辦組織做。修繕是委託管理契約的固定項目，所以代管案件由代管業者處理；業者記了「已轉知屋主」的（RP-04），handler 寫屋主（#1206）。

export type RepairStatus = 'reported' | 'processing' | 'completed';

export interface RepairRec {
  code: RepairCode;
  case: CaseCode;
  movable?: MovableCode;
  description: string;
  channel: 'link' | 'phone';
  /** 電話報修由誰代建。 */
  createdBy?: OrgCode;
  reportedOn: SpecDate;
  status: RepairStatus;
  completedOn?: SpecDate;
  cost?: number;
  costBearer?: 'lessor';
  /** 誰處理；已回報但轉給屋主時是屋主組織。 */
  handler: OrgCode;
  forwardedToOwner?: boolean;
  visibleTo: readonly OrgCode[];
  /** 屋主從動產詳情讀得到的摘要。 */
  ownerSummaryVia?: MovableCode;
  note: string;
}

export const REPAIRS = [
  { code: 'RP-01', case: 'L-05e', movable: 'MV-70', description: '熱水器故障', channel: 'link', reportedOn: '2026-11-10', status: 'completed', completedOn: '2026-11-20', cost: 3200, costBearer: 'lessor', handler: 'A', visibleTo: ['A'], ownerSummaryVia: 'MV-70', note: '示範資料' },
  { code: 'RP-02', case: 'L-05e', movable: 'MV-71', description: '冷氣不冷', channel: 'link', reportedOn: '2026-12-15', status: 'reported', handler: 'A', visibleTo: ['A'], note: '示範資料' },
  { code: 'RP-03', case: 'L-05b', movable: 'MV-40', description: '沙發骨架損壞', channel: 'phone', createdBy: 'D', reportedOn: '2026-12-12', status: 'processing', handler: 'D', visibleTo: ['D'], note: '示範資料' },
  { code: 'RP-04', case: 'L-05c', description: '浴室漏水', channel: 'link', reportedOn: '2026-12-14', status: 'reported', handler: 'OW-CHEN', forwardedToOwner: true, visibleTo: ['OW-CHEN', 'A'], note: '示範資料' },
  { code: 'RP-05', case: 'L-05a', movable: 'MV-03', description: '冷氣異音', channel: 'phone', createdBy: 'OW-LIN', reportedOn: '2026-11-28', status: 'processing', handler: 'OW-LIN', visibleTo: ['OW-LIN'], note: '示範資料' },
] as const satisfies readonly RepairRec[];
