import { authorize, bindAccessContext, checkAccess, Forbidden } from './authorize';
import {
  getCase,
  getOrgName,
  hasValidMandate,
  listCaseEvents,
  listCaseMembers,
  listContractsOfCase,
  loadCaseSnapshot,
  masterLeaseReleasable,
  withCaseMemberTx,
  type CaseContractRow,
  type CaseEventRecord,
  type CaseMemberRecord,
  type CaseRecord,
} from './case-store';
import { abandonBlocker, type AbandonBlocker } from './cases';
import { loadBrokeringView, loadCaseDocumentViews, type BrokeringView, type CaseDocumentView } from './case-documents/view';
import { isMockMode } from './dottedsign';
import { requestContext } from './current-request-context';
import { withTx } from './pg/database';
import { isUlid } from './pg/ulid';
import { toDbContext, type RequestContext } from './request-context';
import { getRecordedNoticeDateForOwner } from './sublease-owner-notice/external-record';

// 案件詳情的資料載入（MIL-184）。詳情頁在 server component 呼叫它，GET /api/cases/[id] 的內容相同。
// 主辦組織成員與案件成員都讀得到；成員、合約與事件各依關係過濾（RLS），讀不到的區段是空的。
// 格式錯誤的 ID、別的組織的 ID、不存在的 ID、不是成員，對外同一個畫面（P0-02 AC1）。

export interface CaseDetailData {
  /** 預設收款帳戶 ID 已移除，連到的包租案件 ID 只給主辦組織。 */
  case: Omit<CaseRecord, 'defaultRentAccountId' | 'defaultDepositAccountId' | 'linkedMasterLeaseCaseId'> & {
    linkedMasterLeaseCaseId?: string | null;
  };
  orgName: string | null;
  isHost: boolean;
  members: CaseMemberRecord[];
  contracts: CaseContractRow[];
  events: CaseEventRecord[];
  /** 畫面用它決定要不要顯示「加入共同承租人」。真正的檢查在寫入的 route。 */
  canManageMembers: boolean;
  /** 畫面用它決定要不要顯示「終止委託」。委託管理案件在生效中，而且呼叫者是受託的管理員或委託人。真正的檢查在 POST /terminate。 */
  canTerminate: boolean;
  /** 畫面用它決定要不要顯示「結束此案件」。代管租賃案件在生效中或退租中，呼叫者是主辦組織的管理員或屋主。「委託已無效」另看 `mandateEnded`。 */
  canRelease: boolean;
  /** 畫面用它決定要不要顯示「放棄案件」（MIL-253）。案件在草稿或簽署中，呼叫者是主辦組織的 admin 或 staff。真正的檢查在 POST /abandon。 */
  canAbandon: boolean;
  /** 契約書以外的簽署文件：附件二、不動產說明書（#855）。只給主辦組織，沒有時是空的。 */
  documents?: CaseDocumentView[];
  /** 經紀業者的委託租賃案件：仲介成交的租約要做的事。 */
  brokering?: BrokeringView | null;
  /** 能指派經紀人與上傳說明書。 */
  canBroker?: boolean;
  /** 能送簽與撤回其他簽署文件。 */
  canSendDocuments?: boolean;
  /** mock 模式才有模擬簽署的按鈕。 */
  mockSigning?: boolean;
  /** 能放棄的人還差什麼（`abandonBlocker`）：先撤回簽署中的文件，或確認雙方已同意終止契約。沒有時是 null。 */
  abandonBlocker: AbandonBlocker | null;
  /** 畫面用它決定要不要顯示「補寄通知」（MIL-211）。轉租案件的主辦組織，管理員與業務人員。真正的檢查在 POST /sublease-owner-notice。 */
  canSendOwnerNotice: boolean;
  /** 畫面用它決定要不要顯示「記錄書面通知」（MIL-259）。轉租案件的主辦組織，管理員與業務人員。真正的檢查在 POST /sublease-owner-notice/record。 */
  canRecordOwnerNotice: boolean;
  /**
   * 代管租賃案件的委託已無效（`registry.on_behalf_mandate` 回零列）。只對代管租賃案件在生效中、退租中、結算中與已結案時計算，其他一律 false。
   * 判定必須在案件所在的組織脈絡內做：沒有組織脈絡時函式回零列，會把有效的委託當成無效。
   * 主辦組織在自己的交易內判定，屋主改走 `withCaseMemberTx`。判定失敗或沒有資格時回 false（隱藏入口），寫入的 route 另有同一個檢查。
   */
  mandateEnded: boolean;
  /**
   * 包租案件的屋主能不能記錄「結束此案件」（MIL-257）。值與 `POST /api/cases/[id]/release` 的判斷相同（共用 `masterLeaseReleasable`）：
   * `ok` 能結束，`term_not_ended` 租期還沒過或沒填租期，`sublease_in_progress` 這個物件有進行中的轉租案件。
   * 只給有 `case.release` 權限的屋主（`canRelease` 為真），而且案件是包租案件、狀態在生效中、退租中或結算中。
   * 其他情況一律是 null（不顯示入口）：不是包租案件、不是屋主、狀態不符、沒有來源申請的舊案件、讀取失敗。
   * 只有原因碼，沒有轉租案件的任何資料。寫入的 route 另有同一個檢查，不靠這個旗標。
   */
  masterLeaseRelease: 'ok' | 'term_not_ended' | 'sublease_in_progress' | null;
  /**
   * 業者已記錄系統外的書面通知時的通知日期（YYYY-MM-DD，MIL-259）。只給轉租案件的屋主（owner 成員）：屋主讀得到「業者已記錄書面通知」與日期，
   * 讀不到備註、通知方式與憑證。主辦組織自己用通知區塊的 GET，這裡是 null。沒有記錄、不是屋主、讀取失敗一律是 null。
   */
  ownerNoticeRecordedOn: string | null;
}

export type CaseDetailLoad =
  | ({ kind: 'ok' } & CaseDetailData)
  | { kind: 'not_found' }
  // 不是組織身分
  | { kind: 'forbidden' };

/**
 * 載入一個案件的詳情。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 inOrgTxAs，才能把拒絕轉成 401、403 的回應。
 */
export async function loadCaseDetail(id: string): Promise<CaseDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    const loaded = await withTx(toDbContext(rc), async (tx): Promise<CaseDetailLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'case.read_summary', { type: 'case', id });
      const record = await getCase(tx, id);
      if (!record) return { kind: 'not_found' };
      // 同一個交易只有一條連線，一次只能執行一個查詢：依序等待，不用 Promise.all。
      // 同時發出多個查詢時，pg 顯示棄用警告（Next 開發工具的「1 Issue」），pg@9 起會直接失敗（#832）
      const orgName = await getOrgName(tx, record.orgId);
      const members = await listCaseMembers(tx, id);
      const contracts = await listContractsOfCase(tx, id);
      const events = await listCaseEvents(tx, id);
      const manage = await checkAccess(tx, 'case_member.manage', { type: 'case', id });
      const terminate = await checkAccess(tx, 'mandate.terminate', { type: 'case', id });
      const release = await checkAccess(tx, 'case.release', { type: 'case', id });
      const abandon = await checkAccess(tx, 'case.abandon', { type: 'case', id });
      const sendOwnerNotice = await checkAccess(tx, 'sublease_owner_notice.send', { type: 'case', id });
      const recordOwnerNotice = await checkAccess(tx, 'sublease_owner_notice.record', { type: 'case', id });
      // 預設收款帳戶 ID 不給案件的所有成員：承租人用不到，要看走 ledger.read_case_setup（MIL-123）
      const { defaultRentAccountId: _rent, defaultDepositAccountId: _deposit, ...publicRecord } = record;
      void _rent;
      void _deposit;
      // 轉租案件連到的包租案件是主辦組織自己的案件（ADR-0030 決議 5），別組織的成員不需要它的 ID
      const isHost = record.orgId === rc.orgId;
      const { linkedMasterLeaseCaseId, ...rest } = publicRecord;
      return {
        kind: 'ok',
        case: isHost ? { ...rest, linkedMasterLeaseCaseId } : rest,
        orgName,
        isHost,
        members,
        contracts,
        events,
        canManageMembers: manage.allowed,
        canTerminate: terminate.allowed,
        // 代管租賃案件在結算中不能結束（動作表的 states 多了結算中，是給包租案件用的）
        canRelease: release.allowed && !isManagedLeaseSettling(record),
        canAbandon: abandon.allowed,
        abandonBlocker: abandon.allowed ? abandonBlocker(await loadCaseSnapshot(tx, record), {}) : null,
        documents: isHost ? await loadCaseDocumentViews(tx, record) : [],
        brokering: isHost ? await loadBrokeringView(tx, record, new Date()) : null,
        canBroker: (await checkAccess(tx, 'mandate.broker_lease', { type: 'case', id })).allowed,
        canSendDocuments: record.currentContractId !== null && (await checkAccess(tx, 'contract.draft_send', { type: 'contract', id: record.currentContractId })).allowed,
        mockSigning: isMockMode(),
        canSendOwnerNotice: sendOwnerNotice.allowed,
        canRecordOwnerNotice: recordOwnerNotice.allowed,
        // 主辦組織的交易已經在案件所在的組織脈絡內，就地判定。屋主在下面另開交易
        mandateEnded: isHost && mandateEndedApplies(record) ? !(await hasValidMandate(tx, id)) : false,
        masterLeaseRelease: null,
        ownerNoticeRecordedOn: null,
      };
    });
    if (loaded.kind !== 'ok' || loaded.case.orgId === rc.orgId) return loaded;
    // 屋主（案件成員）在案件所在的組織之外，兩個旗標各自走 withCaseMemberTx
    const [mandateEnded, ownerNoticeRecordedOn, masterLeaseRelease] = await Promise.all([
      mandateEndedApplies(loaded.case) ? memberMandateEnded(rc, id) : Promise.resolve(false),
      loaded.case.caseKind === 'sublease' ? memberRecordedNoticeDate(rc, id) : Promise.resolve(null),
      loaded.canRelease && loaded.case.caseKind === 'master_lease' ? memberMasterLeaseRelease(rc, id) : Promise.resolve(null),
    ]);
    return { ...loaded, mandateEnded, ownerNoticeRecordedOn, masterLeaseRelease };
  } catch (error) {
    // 沒有權限與不存在對外是同一個畫面
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}

/**
 * 屋主讀業者記錄的書面通知日期（MIL-259）。走 `withCaseMemberTx`，以 `case.read_summary` 授權，只讀通知日期一欄，
 * 而且只有 owner 關係讀得到（承租人、共同承租人與出租人在轉租案件也是成員，但拿到 null）。
 * 失敗方向是 null：不是成員、被拒絕就不顯示，不影響案件詳情的其他部分。
 */
async function memberRecordedNoticeDate(rc: Extract<RequestContext, { kind: 'org' }>, caseId: string): Promise<string | null> {
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'case.read_summary' }, (tx) => getRecordedNoticeDateForOwner(tx));
  } catch (error) {
    if (error instanceof Forbidden) return null;
    throw error;
  }
}

function isManagedLeaseSettling(record: { caseKind: string; businessType: string | null; state: string }): boolean {
  return record.caseKind === 'lease' && record.businessType === 'managed' && record.state === 'settling';
}

/**
 * 屋主讀「能不能記錄包租案件結束」（MIL-257）。走 `withCaseMemberTx`，以寫入的動作 `case.release` 授權：不是屋主、狀態不符都丟 Forbidden，
 * 所以只有 route 會放行的人拿得到旗標。授權後已切到案件所在的組織，才能看到舊的轉租案件。
 * 失敗方向是 null：被拒絕、沒有來源申請、案件不在這個組織，一律不顯示入口。
 */
async function memberMasterLeaseRelease(rc: Extract<RequestContext, { kind: 'org' }>, caseId: string): Promise<CaseDetailData['masterLeaseRelease']> {
  try {
    const check = await withCaseMemberTx(rc, { caseId, action: 'case.release' }, (tx) => masterLeaseReleasable(tx, tx.caseId, new Date()));
    return check === 'ok' || check === 'term_not_ended' || check === 'sublease_in_progress' ? check : null;
  } catch (error) {
    if (error instanceof Forbidden) return null;
    throw error;
  }
}

/** 只有代管租賃案件在這幾個狀態，「委託已無效」才有意義。其他狀態與案件種類一律不算。 */
function mandateEndedApplies(record: { caseKind: string; businessType: string | null; state: string }): boolean {
  return (
    record.caseKind === 'lease' &&
    record.businessType === 'managed' &&
    (record.state === 'active' || record.state === 'move_out' || record.state === 'settling' || record.state === 'closed')
  );
}

/**
 * 屋主（案件成員）讀「委託已無效」。屋主的交易沒有案件所在的組織脈絡，函式在那裡回零列，會把有效的委託當成無效。
 * 所以走 `withCaseMemberTx`：它先以讀取動作 `case.read_summary` 授權，再切到案件所在的組織，才呼叫 `hasValidMandate`。
 * 失敗方向是 false：不是成員、被拒絕、任何錯誤都回 false，畫面不顯示結束入口。寫入的 route 另有同一個檢查，不靠這個旗標。
 */
async function memberMandateEnded(rc: Extract<RequestContext, { kind: 'org' }>, caseId: string): Promise<boolean> {
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'case.read_summary' }, async (tx) => !(await hasValidMandate(tx, tx.caseId)));
  } catch (error) {
    if (error instanceof Forbidden) return false;
    throw error;
  }
}
