import { NextRequest } from 'next/server';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { authorize } from '@/lib/authorize';
import { getContract, getContractCaseId, lockCaseDrafts, saveDraft } from '@/lib/contracts';
import { withSignatory } from '@/lib/contract-types/signatory';
import { withPayeeAccount } from '@/lib/contracts/payee-account';
import { contractAsSent } from '@/lib/contracts/send-check';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { loadMasterLeaseSendFacts } from '@/lib/master-lease-validity/facts';
import { loadCoOwnerConsentFacts } from '@/lib/ownership/consent-facts';
import { loadLeasingAuthorityFacts } from '@/lib/ownership/send-facts';
import { inOrgTx, readInOrgTx, readJson } from '@/lib/org-route';
import type { OrgTx } from '@/lib/pg/with-tx';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { BROKER_SLOT } from '@/lib/practitioner-assignment/broker-slot';
import { buildPractitionerPayload } from '@/lib/practitioner-assignment/payload';
import { loadPrintedOf, readPrintedSource } from '@/lib/practitioner-assignment/printed';
import { getAssignments, holdOwnEntities, replaceAssignments } from '@/lib/practitioner-assignment/repository';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import { NOT_OWN_ASSIGNMENT, resolveAssignmentFacts, validateAssignments } from '@/lib/practitioner-assignment/service';
import { refreshPracticeFields } from '@/lib/practice-platform-fields';
import { loadContractRoutingFacts } from '@/lib/signature-routing/repository';

// 執業人員的指派（MIL-69）。人選一律來自 practiceRegistry，不接受手動輸入（ADR-0018 決議 10 第 6 項）。
// 登錄查詢在交易外（ADR-0012 決議 10）：先在交易內讀合約、分流條件與指派，再算選項與檢查。
// GET 回指派選項、目前的指派與送簽前檢查的結果，wizard 的指派欄位與確認頁共用。
// GET ?only=printed 只回簽署欄要印的執業人員，詳情頁用。
//
// 簽章人員只從自家組織指派（MIL-200，ADR-0029 決議 3）：登錄只回自家組織的人，別的組織的 ID 與不存在的 ID 回應相同。
// 回傳的選項只有姓名，不含 email。當事人簽署人的真實 email 由 PUT 在伺服端補進合約欄位，不經過瀏覽器。
// 指派存成案件成員，寫入需要 case_member.manage。

async function loadForAssignment(tx: OrgTx, id: string, action: 'contract.read' | 'contract.draft_send') {
  await authorize(tx, action, { type: 'contract', id });
  const contract = await getContract(tx, id);
  if (!contract) return null;
  // 送簽預覽與送簽用同一組權源事實，原因一致（MIL-205）
  const leasingAuthority = await loadLeasingAuthorityFacts(tx, contract);
  // 共有人的同意門檻（MIL-226）：與送簽用同一組事實，原因一致
  const coOwnerConsent = await loadCoOwnerConsentFacts(tx, contract);
  // 轉租合約對包租案件的事實（MIL-211 資料段二甲）：與送簽用同一組，原因一致
  const masterLease = await loadMasterLeaseSendFacts(tx, contract);
  return {
    contract,
    routing: await loadContractRoutingFacts(tx, id),
    stored: await getAssignments(tx, id),
    leasingAuthority,
    coOwnerConsent,
    masterLease,
    // 委託管理合約算現況確認附件頁的頁碼要用清單（MIL-212）
    mandateItems: contract.contract_type === 'management' ? await getMandateItems(tx, id) : undefined,
  };
}

export async function GET(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 詳情頁只要簽署欄印的人，不必算選項與檢查，也不讀完整的收款帳號
  const printedOnly = request.nextUrl.searchParams.get('only') === 'printed';
  const read = await readInOrgTx(async (tx) => {
    const loaded = await loadForAssignment(tx, id, 'contract.read');
    if (!loaded) return null;
    return {
      ...loaded,
      printedSource: await readPrintedSource(tx, loaded.contract),
      // 算附件頁碼用送簽時會印的那一份（和送簽前檢查相同），含完整的收款帳號：只留在記憶體，不進回應，也不寫回合約（#1567）
      previewContract: printedOnly ? null : await withPayeeAccount(tx, await contractAsSent(tx, loaded.contract)),
    };
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const { contract, previewContract, routing, stored, printedSource, leasingAuthority, coOwnerConsent, masterLease, mandateItems } = read.value;
  if (!routing.ok) return jsonError(400, routing.reason);

  const assignments = stored.map(({ slot, entityId, practitionerId, partySignerId }) => ({
    slot,
    entityId,
    practitionerId,
    partySignerId,
  }));
  // 已送簽的合約是送簽當時的人（#1679）
  if (!previewContract) {
    return jsonOk({ data: { printed: await loadPrintedOf(printedSource, getPracticeRegistry()) } });
  }
  // 精靈頁的 server component 用同一個函式載入首屏資料（MIL-176）
  return jsonOk({ data: await buildPractitionerPayload({ contract, previewContract, routing, assignments, leasingAuthority, coOwnerConsent, masterLease, ...(mandateItems ? { mandateItems } : {}) }) });
}

function parseAssignments(body: unknown): PractitionerAssignmentInput[] | null {
  const list = (body as { assignments?: unknown } | null)?.assignments;
  if (!Array.isArray(list)) return null;
  const parsed: PractitionerAssignmentInput[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') return null;
    const { slot, entityId, practitionerId, partySignerId } = item as Record<string, unknown>;
    if (typeof slot !== 'string' || typeof entityId !== 'string' || typeof practitionerId !== 'string') return null;
    if (partySignerId !== null && partySignerId !== undefined && typeof partySignerId !== 'string') return null;
    parsed.push({ slot, entityId, practitionerId, partySignerId: partySignerId ?? null });
  }
  return parsed;
}

const NOT_DRAFT = '僅草稿可改派；已送簽的合約請先撤回';

// 整批取代草稿的指派。只有草稿可改派；送簽後改派一律是撤回後衍生新草稿（ADR-0018 決議 11）。
export async function PUT(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 經紀人的席位由經紀業者自己指派（ADR-0106 決議 8），請求裡帶的值不收，已指派的保留
  const assignments = parseAssignments(await readJson(request))?.filter((a) => a.slot !== BROKER_SLOT) ?? null;

  const read = await readInOrgTx((tx) => loadForAssignment(tx, id, 'contract.draft_send'));
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const { contract, routing, stored } = read.value;
  if (contract.status !== 'draft') return jsonError(409, NOT_DRAFT);
  if (!assignments) return jsonError(400, '指派資料的格式不正確');
  if (!routing.ok) return jsonError(400, routing.reason);
  const resolution = getPracticeRegistry();
  const error = await validateAssignments(routing.facts, assignments, resolution, stored);
  if (error) return jsonError(400, error);
  // 案件成員要寫執業人員的 party，合約欄位要補當事人簽署人的真實 email。都在交易外查登錄（ADR-0012 決議 10）
  const resolved = await resolveAssignmentFacts(routing.facts, assignments, resolution);
  if (!resolved.ok) return jsonError(400, resolved.error);

  // 寫入時再鎖合約確認仍是草稿：驗證期間合約可能已被送簽
  return inOrgTx(async (tx) => {
    // 合約掛在案件下時，指派是案件的成員，必須有管理案件成員的權限。
    // 授權同時鎖住經手紀錄，所以排在鎖合約之前：順序和換手相同，相反就會互等（ADR-0122 決議 4）
    const caseId = await getContractCaseId(tx, id);
    if (caseId) await authorize(tx, 'case_member.manage', { type: 'case', id: caseId });
    await lockCaseDrafts(tx, id);
    const locked = await getContract(tx, id, 'update');
    if (!locked) return contractNotFound();
    if (locked.status !== 'draft') return jsonError(409, NOT_DRAFT);
    // 查登錄之後執業主體可能被改判給別的組織：鎖住再確認一次（議題 #1789）
    if (!(await holdOwnEntities(tx, assignments))) return jsonError(400, NOT_OWN_ASSIGNMENT);
    await replaceAssignments(tx, id, assignments, resolved.value.seats);
    // 執業主體是甲方或乙方時，那一方的簽署人姓名與 email 由所選的當事人簽署人帶入（ADR-0018 決議 2）。email 在這裡補，不經過瀏覽器。
    // 當事人名稱是公司的登記名稱，由下面的 refreshPracticeFields 帶入；簽署人姓名是所選簽署人帳號的顯示名稱，平台沒有核對過（#1287）
    let fields = locked.fields;
    for (const fill of resolved.value.partyFills) {
      fields = withSignatory({ contract_type: locked.contract_type, fields }, fill.role, { name: fill.name, email: fill.email });
    }
    // 改派之後，契約上的執業人員與業者登記資料跟著換（#855）
    fields = await refreshPracticeFields(tx, locked, fields);
    if (fields !== locked.fields) await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields });
    return jsonOk({ data: { assignments } });
  });
}
