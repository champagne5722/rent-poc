import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import {
  attachContract,
  CaseCreationBlocked,
  contractTypeForNewCase,
  createCaseFromProperty,
  findActiveMemberIdentity,
  findCoveringMasterLeaseCase,
  routingForNewCase,
} from '@/lib/case-store';
import { isPropertyCaseKind } from '@/lib/cases';
import { annexRowOf } from '@/lib/equipment';
import { annexMovables } from '@/lib/movables';
import { buildSigningProgress } from '@/lib/contract-list-load';
import { createContract, listContracts } from '@/lib/contracts';
import { inquiryForDraft, markInquiryDrafted } from '@/lib/inquiries';
import {
  CONTRACT_TYPES,
  DEFAULT_CONTRACT_TYPE,
  contractTypeDefinition,
  initialFieldsFor,
  withParty,
} from '@/lib/contract-types';
import type { ContractType } from '@/lib/labels';
import { inOrgTxAs, readInOrgTx, readJson } from '@/lib/org-route';
import { withRightsScope } from '@/lib/ownership/consent-facts';
import { canCreateCase, PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '@/lib/ownership/gate';
import { getOwnershipGate } from '@/lib/ownership/repository';
import { isUlid } from '@/lib/pg/ulid';
import { getProperty } from '@/lib/properties';
import { propertyNotFound } from '@/lib/properties/not-found';
import { BROKER_NOT_ALLOWED_CODE, BROKER_NOT_ALLOWED_MESSAGE } from '@/lib/practitioner-assignment/broker-choice';
import { canMediateBroker } from '@/lib/practitioner-assignment/broker-guard';
import { jsonOk, jsonError } from '@/lib/http';
import type { LeaseContractFields, SubleaseContractFields } from '@/lib/types';
import { caseKindRequired } from './legacy-path';
import { createManagementFromRequest, legacyManagementPathClosed } from './management-route';

// 清單與工作台共用。簽署進度一次批次查回整頁合約，以合約編號為鍵（MIL-72）。
// 沒有簽署任務的合約（草稿、沒有回填的舊合約）不在 signing_progress 裡。
// 清單只需要角色、姓名與狀態，不回簽署人的 email。
export async function GET() {
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'org' });
    return listContracts(tx);
  });
  if (!read.ok) return read.response;
  const contracts = read.value;
  const signingProgress = await buildSigningProgress(contracts);
  return jsonOk({ data: contracts, signing_progress: signingProgress });
}

// 建立合約草稿，欄位快照由合約類型定義產生（綁定範本版本，見 contract-types）。
// - 租賃、包租、轉租合約：必須帶 `case_kind`，從物件與案件種類建立（createFromCaseKind）。不帶 `case_kind` 回 400 `case_kind_required`。
// - 委託管理合約（MIL-74）：不綁單一物件，只能由業者從已接受的申請建立（MIL-212，`case_kind: 'management'` 加 `request_id`，
//   見 management-route.ts）。舊的建立方式（`contract_type: 'management'`）回 400 `management_requires_request`。
//
// 建約第一步先建立案件，合約掛在案件下（ADR-0023 決議 1，MIL-115）。
//
// 物件通過平台的文件核對後才能建立（ADR-0028 決議 5，MIL-205）。檢查在 createCaseFromProperty 裡，丟 CaseCreationBlocked，
// 這裡轉成 409 與 code `property_not_verified`。
function propertyNotVerified(): Response {
  return jsonError(409, PROPERTY_NOT_VERIFIED_MESSAGE, PROPERTY_NOT_VERIFIED_CODE);
}

// 從物件與案件種類建立（MIL-209，ADR-0030）。body 必須帶 `case_kind`。不帶 `case_kind` 的舊路徑已全部關閉（見 `legacy-path.ts`）。新路徑的規則：
// - 物件識別：`property_id` 是呼叫者組織自己的物件（一列一個租賃單位）。沒帶、格式錯誤、別的組織的、不存在、沒有權限，
//   回應與 GET /api/properties/[id] 的「不存在」逐位元相同（`propertyNotFound()`，ADR-0028）。
// - 案件種類：`lease`、`master_lease`、`sublease`。委託管理案件不綁單一物件，不走這裡（MIL-212）。
// - 檢查全部在伺服端重做：物件已核對、組織種類與案件種類相符、執業主體的業別與專任管理人員、
//   轉租案件的包租案件由伺服端用自家案件查，呼叫端不能傳上層案件的 ID，也不能指定業務類型。
// - 合約類型由案件種類決定（`contractTypeForNewCase`）。分流條件由案件種類推出，body 只讀 `routing.brokerMediated`。
// - 包租案件（MIL-211）：body 必須帶 `request_id`，是這個業者已接受的住宅包租申請。沒帶、格式錯誤、別的組織的、不存在、
//   已結束、不涵蓋這個單位、種類不符，回應都相同（409 `source_request_invalid`）。案件的出租人（`lessor` 成員）與合約的出租人姓名、
//   email 由申請的委託人（屋主）帶入，不取自呼叫端，也不是建立案件的業者。申請讀不到委託人時回 409 `request_principal_unavailable`。
// - 轉租案件（MIL-211）：`owner` 成員由伺服端取自包租案件的出租人（屋主），呼叫端不能指定。包租案件必須 active 而且包租合約已簽完。
//   包租合約的租期帶入轉租合約的 `masterLeaseStart`、`masterLeaseEnd`。
// - 從詢問擬約（#762，#569 定案）：租賃案件得帶 `inquiry_id`。詢問必須屬於這個組織、指向這個物件的刊登、還沒擬約、
//   聯絡資料還在，否則回 409 `inquiry_invalid`（各種原因同一個回應）。承租人的姓名與 Email 由詢問帶入，租金、押金與起租日
//   由刊登帶入，刊登者之後得改。承租人的手機帶入租約承租人的聯絡電話（ADR-0108 決議 3）。
//   建好合約後詢問變成已擬約，並記下合約。承租人的 party 仍在送簽時建立。
// 被擋下回 409：`property_not_verified`，或 decideCaseCreation 的原因碼（例如 `host_org_not_allowed`、`no_valid_master_lease`）。
async function createFromCaseKind(input: {
  contract_type?: unknown;
  property_id?: unknown;
  case_kind?: unknown;
  routing?: unknown;
  request_id?: unknown;
  inquiry_id?: unknown;
}): Promise<Response> {
  if (!isPropertyCaseKind(input.case_kind)) return jsonError(400, '不認得的案件種類');
  const caseKind = input.case_kind;
  const type = contractTypeForNewCase(caseKind);
  if (input.contract_type !== undefined && input.contract_type !== type) return jsonError(400, '合約類型與案件種類不符');
  const routingInput = typeof input.routing === 'object' && input.routing !== null ? (input.routing as { brokerMediated?: unknown }) : {};
  const brokerMediated = routingInput.brokerMediated === true;
  if (!isUlid(input.property_id)) return propertyNotFound();
  const propertyId = input.property_id;

  return inOrgTxAs(async (tx, rc) => {
    // 平台營運者的組織沒有物件，也不建案件。與不存在同一個回應
    if (rc.orgKind === 'platform') return propertyNotFound();
    // 居間只限主辦組織自己兼營經紀業（MIL-200）：伺服端查呼叫者自己組織的經紀業別，不接受前端的旗標。
    // 屋主組織送 brokerMediated: true 在這裡被擋，在物件的授權之前，回應與沒有經紀業別的業者相同
    if (brokerMediated && !(await canMediateBroker(tx, rc.orgKind))) {
      return jsonError(409, BROKER_NOT_ALLOWED_MESSAGE, BROKER_NOT_ALLOWED_CODE);
    }
    // 以物件為對象授權：看不到的物件、不存在的物件與沒有權限，Forbidden 轉成同一個「不存在」回應
    await authorize(tx, 'contract.draft_send', { type: 'property', id: propertyId });
    const property = await getProperty(tx, propertyId);
    if (!property) return propertyNotFound();
    if (property.archived_at) return jsonError(409, '物件已封存，不能建立合約');
    // 未核對優先於案件種類的檢查。createLeaseCase 最前面還會再檢查一次
    if (!canCreateCase(await getOwnershipGate(tx, property.rental_unit_id))) return propertyNotVerified();
    // 從詢問擬約：寫入任何資料前先檢查
    let inquiry: Awaited<ReturnType<typeof inquiryForDraft>> = null;
    if (input.inquiry_id !== undefined) {
      inquiry = caseKind === 'lease' && isUlid(input.inquiry_id) ? await inquiryForDraft(tx, input.inquiry_id) : null;
      if (!inquiry || inquiry.propertyId !== propertyId) return jsonError(409, '這筆詢問不能用來擬約', 'inquiry_invalid');
    }
    let caseId: string;
    try {
      // 只有包租案件讀 request_id，其他種類由伺服端依自己的有效申請選（MIL-239）。包租案件沒帶或格式錯誤時傳 null，
      // createCaseFromProperty 在寫入前擋下，回應與申請不存在相同
      const sourceRequestId = caseKind === 'master_lease' && isUlid(input.request_id) ? input.request_id : null;
      caseId = await createCaseFromProperty(tx, { orgId: rc.orgId, orgKind: rc.orgKind, lessorPartyId: rc.partyId, property, caseKind, sourceRequestId });
    } catch (error) {
      // createCaseFromProperty 在寫入任何資料前就丟錯，這裡回應不會留下半套資料
      if (error instanceof CaseCreationBlocked) {
        const reason = error.reasons[0];
        return reason.code === PROPERTY_NOT_VERIFIED_CODE ? propertyNotVerified() : jsonError(409, reason.message, reason.code);
      }
      throw error;
    }
    // 案件建成就代表組織種類能建這種案件，所以分流條件一定算得出來
    const routing = routingForNewCase(rc.orgKind, caseKind, brokerMediated);
    if (!routing) throw new Error('案件已建立，但分流條件算不出來');
    // 設備附件由租賃單位裡使用中的動產帶入（#516、#517）：主辦組織自己的，代管的租賃案件再加屋主的
    const equipmentAnnex = (await annexMovables(tx, { rentalUnitId: property.rental_unit_id, contractType: type, caseId })).map(annexRowOf);
    // 權利範圍由伺服器端依最新核對的所有權部帶入（MIL-226）
    let fields = await withRightsScope(tx, type, property.rental_unit_id, initialFieldsFor(type, { property, equipmentAnnex, routing }));
    if (caseKind === 'master_lease') {
      // 出租人是案件的 lessor 成員（申請的委託人）。姓名與 email 由資料庫的成員與當事人帶入，使用者不能改（PUT 合約時鎖住）
      const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
      if (!lessor) throw new Error('包租案件已建立，但找不到出租人成員');
      fields = withParty({ contract_type: type, fields }, 'party_a', { name: lessor.displayName, email: lessor.email });
    } else if (caseKind === 'sublease') {
      // 轉租期間不得逾包租期間：把已簽完的包租合約的租期帶入轉租合約，之後使用者不能改（PUT 合約時鎖住）
      const masterLease = await findCoveringMasterLeaseCase(tx, property.rental_unit_id);
      if (masterLease?.leaseStart && masterLease.leaseEnd) {
        fields = { ...(fields as SubleaseContractFields), masterLeaseStart: masterLease.leaseStart, masterLeaseEnd: masterLease.leaseEnd };
      }
    } else if (routing.caseKind === 'lease' && routing.businessType === 'managed') {
      // 代管的租賃案件：合約的出租人是委託人（屋主）。姓名與 email 取自案件的 lessor 成員，它取自委託管理案件的 mandator（MIL-212 資料段二）
      const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
      if (!lessor) throw new Error('代管租賃案件已建立，但找不到出租人成員');
      fields = withParty({ contract_type: type, fields }, 'party_a', { name: lessor.displayName, email: lessor.email });
    }
    if (inquiry) {
      // 承租人與刊登的條件帶入。租賃案件的合約類型一定是 lease，欄位是 LeaseContractFields
      fields = withParty({ contract_type: type, fields }, 'party_b', { name: inquiry.name, email: inquiry.email });
      const lease = fields as LeaseContractFields;
      fields = {
        ...lease,
        rent: inquiry.rent,
        deposit: inquiry.deposit,
        startDate: inquiry.availableFrom ?? lease.startDate,
        ...(inquiry.phone ? { partyB: { ...lease.partyB, phone: inquiry.phone } } : {}),
      };
    }
    const id = await createContract(tx, { property_id: property.id, fields, contract_type: type, case_id: caseId });
    await attachContract(tx, caseId, id, { actor: { partyId: rc.partyId } });
    if (inquiry) await markInquiryDrafted(tx, input.inquiry_id as string, id);
    return jsonOk({ data: { id, case_id: caseId, case_kind: caseKind } }, { status: 201 });
  });
}

export async function POST(request: NextRequest) {
  const body = await readJson(request);
  const input =
    typeof body === 'object' && body !== null
      ? (body as { contract_type?: unknown; property_id?: unknown; case_kind?: unknown; routing?: unknown; request_id?: unknown; inquiry_id?: unknown })
      : {};
  // 委託管理案件由業者從已接受的申請建立（MIL-212），不綁單一物件，不走 createFromCaseKind
  if (input.case_kind === 'management') return createManagementFromRequest(input);
  if (input.case_kind !== undefined) return createFromCaseKind(input);
  const contractType = input.contract_type ?? DEFAULT_CONTRACT_TYPE;
  if (typeof contractType !== 'string' || !(CONTRACT_TYPES as readonly string[]).includes(contractType)) {
    return jsonError(400, '不認得的合約類型');
  }
  const type = contractType as ContractType;

  // 委託管理合約不綁單一物件，只能由業者從已接受的申請建立（MIL-212）。舊的建立方式不檢查組織種類與申請，已關閉
  if (!contractTypeDefinition(type).requiresProperty) return legacyManagementPathClosed();

  // 舊建立方式（不帶 case_kind）已全部關閉（MIL-211 資料段二乙關包租與轉租，MIL-235 關自管租賃）。
  // 案件從物件往下建：租賃、包租、轉租都只走帶 case_kind 的新路徑，伺服端才會建案件並檢查委託管理案件
  return caseKindRequired();
}
