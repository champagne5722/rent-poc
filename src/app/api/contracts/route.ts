import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { contractTypeForNewCase } from '@/lib/case-store';
import { isPropertyCaseKind } from '@/lib/cases';
import { buildSigningProgress } from '@/lib/contract-list-load';
import { listContracts } from '@/lib/contracts';
import { createCaseDraftFromProperty } from '@/lib/contracts/create-draft';
import { CONTRACT_TYPES, DEFAULT_CONTRACT_TYPE, contractTypeDefinition } from '@/lib/contract-types';
import type { ContractType } from '@/lib/labels';
import { inOrgTxAs, readInOrgTx, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { propertyNotFound } from '@/lib/properties/not-found';
import { jsonOk, jsonError } from '@/lib/http';
import { caseKindRequired } from './legacy-path';
import { draftCreateResponse } from './draft-response';
import { createLettingMandateFromRequest } from './letting-mandate-route';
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

// 從物件與案件種類建立（MIL-209，ADR-0030）。body 必須帶 `case_kind`。不帶 `case_kind` 的舊路徑已全部關閉（見 `legacy-path.ts`）。新路徑的規則：
// - 物件識別：`property_id` 是呼叫者組織自己的物件（一列一個租賃單位）。沒帶、格式錯誤、別的組織的、不存在、沒有權限，
//   回應與 GET /api/properties/[id] 的「不存在」逐位元相同（`propertyNotFound()`，ADR-0028）。
// - 案件種類：`lease`、`master_lease`、`sublease`。委託管理案件不綁單一物件，不走這裡（MIL-212）。
// - 檢查全部在伺服端重做：物件已核對、組織種類與案件種類相符、執業主體的業別與專任管理人員、
//   轉租案件的包租案件由伺服端用自家案件查，呼叫端不能傳上層案件的 ID，也不能指定業務類型。
// - 合約類型由案件種類決定（`contractTypeForNewCase`）。分流條件由案件種類推出，居間由平台判定，body 的 `routing` 不讀。
// - 包租案件（MIL-211）：body 必須帶 `request_id`，是這個業者已接受的住宅包租申請。沒帶、格式錯誤、別的組織的、不存在、
//   已結束、不涵蓋這個單位、種類不符，回應都相同（409 `source_request_invalid`）。案件的出租人（`lessor` 成員）與合約的出租人姓名、
//   email 由申請的委託人（屋主）帶入，不取自呼叫端，也不是建立案件的業者。申請讀不到委託人時回 409 `request_principal_unavailable`。
// - 轉租案件（MIL-211）：`owner` 成員由伺服端取自包租案件的出租人（屋主），呼叫端不能指定。包租案件必須 active 而且包租合約已簽完。
//   包租合約的租期帶入轉租合約的 `masterLeaseStart`、`masterLeaseEnd`。
// - 從詢問擬約（#762，#569 定案）：`case_kind` 是 `lease` 或 `sublease` 時得帶 `inquiry_id`（`master_lease` 帶了回 `inquiry_invalid`）。
//   詢問必須屬於這個組織、指向這個物件的刊登、還沒擬約、聯絡資料還在，否則回 409 `inquiry_invalid`（各種原因同一個回應）。
//   帶了詢問時，案件種類由伺服端依「組織憑哪一種申請持有這個租賃單位」決定，不採用 body 的 `case_kind`（#1454，`leaseOutCaseKindOn`）：
//   屋主與代管業者建租賃案件，包租業者建轉租案件。包租案件無效時回的原因碼和直接建轉租案件相同（例如 `no_valid_master_lease`）。
//   承租人的姓名與 Email 由詢問帶入，租金、押金與起租日由刊登帶入，刊登者之後得改。承租人的手機帶入合約的承租人聯絡電話
//   （ADR-0108 決議 3；轉租合約在 `terms.partyB`）。回應的 `case_kind` 是實際建立的種類。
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
  // 這裡用請求的 case_kind 比對 contract_type。帶 inquiry_id 時，實際的案件種類之後由伺服端決定（leaseOutCaseKindOn），
  // 所以這個比對只檢查請求本身前後一致，不代表建出的合約類型：包租業者送 lease 加 contract_type: 'lease' 仍會建出轉租合約
  const type = contractTypeForNewCase(caseKind);
  if (input.contract_type !== undefined && input.contract_type !== type) return jsonError(400, '合約類型與案件種類不符');
  if (!isUlid(input.property_id)) return propertyNotFound();
  const propertyId = input.property_id;

  return inOrgTxAs(async (tx, rc) => {
    // 以物件為對象授權：看不到的物件、不存在的物件與沒有權限，Forbidden 轉成同一個「不存在」回應
    await authorize(tx, 'contract.draft_send', { type: 'property', id: propertyId });
    // 核心在 lib/contracts/create-draft.ts（種子共用）。不傳時間，由資料庫在寫入當下取，不讀請求內容
    const result = await createCaseDraftFromProperty(
      tx,
      { orgId: rc.orgId, partyId: rc.partyId, hasPracticeEntity: rc.hasPracticeEntity },
      { propertyId, caseKind, requestId: input.request_id, inquiryId: input.inquiry_id },
    );
    return draftCreateResponse(result, () => propertyNotFound());
  });
}

export async function POST(request: NextRequest) {
  const body = await readJson(request);
  const input =
    typeof body === 'object' && body !== null
      ? (body as { contract_type?: unknown; property_id?: unknown; case_kind?: unknown; routing?: unknown; request_id?: unknown; rental_unit_id?: unknown; inquiry_id?: unknown })
      : {};
  // 委託管理案件由業者從已接受的申請建立（MIL-212），不綁單一物件，不走 createFromCaseKind
  if (input.case_kind === 'management') return createManagementFromRequest(input);
  // 委託租賃案件由經紀業者從已接受的申請建立（ADR-0112 決議 10）
  if (input.case_kind === 'letting_mandate') return createLettingMandateFromRequest(input);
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
