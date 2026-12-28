import { readCaseEndSource, type CaseEndSource } from './case-end-source';
import { listCurrentPartyRelations, type CaseEventRecord, type CaseMemberRecord, type CaseRecord } from './case-store';
import type { OrgTx } from './pg/with-tx';
import { effectiveNoticeOf } from './termination-notices/read';
import type { TerminationBasis } from './termination-notices/rules';

// 案件詳情送到瀏覽器前的過濾（#1377）。案件 API（GET /api/cases/[id]）與屋主的案件頁（case-detail-load.ts）共用，
// 兩條路徑不各寫一份，所以不會一邊拿掉的欄位另一邊還留著。

/** 送到瀏覽器的案件成員：email 只給主辦組織與成員自己，其他是 null。 */
export type PublicCaseMember = Omit<CaseMemberRecord, 'email'> & { email: string | null };

/** 送到瀏覽器的案件：預設收款帳戶一律移除，連到的包租案件只給主辦組織，月租金與目前合約依關係清空。 */
export type PublicCaseRecord = Omit<CaseRecord, 'defaultRentAccountId' | 'defaultDepositAccountId' | 'linkedMasterLeaseCaseId'> & {
  linkedMasterLeaseCaseId?: string | null;
  /** 結案後結束的來源（#1556）。只給主辦組織；別的組織的成員、還沒結案或沒有紀錄時是 null。 */
  endSource: CaseEndSource | null;
  /**
   * 提前終止是哪一種（#1603）。一方通知終止：有效的終止通知記的依據。雙方同意提前終止：`mutual_agreement`。
   * 只給主辦組織。#1603 之前結束的提前終止分不出來，是 null。
   */
  endBasis: TerminationBasis | 'mutual_agreement' | null;
};

/**
 * 案件事件的對外形狀（#1556）。結束的來源只給主辦組織：別的組織的成員讀到的事件內容拿掉 `endSource` 這個鍵，
 * 否則結案事件會把來源帶出去。發起退租事件既有的 `endReason` 維持原樣，那是這張票之前就有的行為。
 */
export function publicCaseEvents<T extends Pick<CaseEventRecord, 'payload'>>(events: readonly T[], viewer: { isHost: boolean }): T[] {
  if (viewer.isHost) return [...events];
  return events.map((e) => {
    if (!('endSource' in e.payload)) return e;
    const { endSource: _omit, ...payload } = e.payload;
    void _omit;
    return { ...e, payload };
  });
}

/** 目前身分在這個案件現在有效的關係只有 `owner`。 */
async function isOwnerOnly(tx: OrgTx, caseId: string): Promise<boolean> {
  const relations = await listCurrentPartyRelations(tx, caseId);
  return relations.length > 0 && relations.every((r) => r === 'owner');
}

/** 沒有終止通知的提前終止：最近一筆發起退租的事件記的是雙方同意時回 mutual_agreement，其他（#1603 之前的事件）回 null。 */
async function mutualAgreementOf(tx: OrgTx, caseId: string): Promise<'mutual_agreement' | null> {
  const { rows } = await tx.query<{ kind: string | null }>(
    `SELECT e.payload ->> 'terminationKind' AS kind FROM org.case_events e
      WHERE e.org_id = current_setting('app.org_id', true) AND e.case_id = $1 AND e.type = 'move_out_started' AND e.from_state IS DISTINCT FROM e.to_state
      ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1`,
    [caseId],
  );
  return rows[0]?.kind === 'mutual_agreement' ? 'mutual_agreement' : null;
}

/**
 * 成員的 email 只給主辦組織（#966）；別的組織的成員只看到關係與姓名，另依 #1377 給成員自己那一列的 email。
 */
export function publicCaseMembers(members: readonly CaseMemberRecord[], viewer: { isHost: boolean; partyId: string }): PublicCaseMember[] {
  return members.map((m) => ({ ...m, email: viewer.isHost || m.partyId === viewer.partyId ? m.email : null }));
}

/**
 * 案件詳情的案件欄位與成員的對外形狀。
 * - 預設收款帳戶 ID 不給案件的所有成員：承租人用不到，要看走 ledger.read_case_setup（MIL-123）。
 * - 轉租案件連到的包租案件是主辦組織自己的案件（ADR-0030 決議 5），別組織的成員不需要它的 ID。
 * - 轉租案件的 owner（屋主）只讀得到租期與狀態（MIL-211，P0-09 AC5）。轉租租金是包租業者與次承租人之間的約定，
 *   目前的合約 ID 讓屋主知道有合約。只有 owner 這一個關係的別組織成員，兩者都不給。案件本身的列由 RLS 放行整列，所以在這裡過濾。
 */
export async function publicCaseDetail(
  tx: OrgTx,
  viewer: { orgId: string; partyId: string },
  record: CaseRecord,
  members: readonly CaseMemberRecord[],
): Promise<{ case: PublicCaseRecord; members: PublicCaseMember[]; isHost: boolean }> {
  const isHost = record.orgId === viewer.orgId;
  const { defaultRentAccountId: _rent, defaultDepositAccountId: _deposit, linkedMasterLeaseCaseId, ...rest } = record;
  void _rent;
  void _deposit;
  const endSource = isHost ? await readCaseEndSource(tx, record.id) : null;
  // 依據只在案件以提前終止結束時才有意義，其他情況不查
  const endBasis = endSource === 'early_termination' ? ((await effectiveNoticeOf(tx, record.id))?.basis ?? (await mutualAgreementOf(tx, record.id))) : null;
  const publicRecord: PublicCaseRecord = isHost ? { ...rest, linkedMasterLeaseCaseId, endSource, endBasis } : { ...rest, endSource, endBasis };
  if (!isHost && (await isOwnerOnly(tx, record.id))) {
    publicRecord.monthlyRent = null;
    publicRecord.currentContractId = null;
  }
  return { case: publicRecord, members: publicCaseMembers(members, { isHost, partyId: viewer.partyId }), isHost };
}
