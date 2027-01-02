import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { currentNoticeVersion } from '../consent/version-check';
import type { NoticeType } from '../consent/notices';
import { nextAnchorKey } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { taipeiDateOf } from '../review-period';
import type { Read, Row } from './stale-membership-test-kit';

// stale-membership-suite.ts 的樣本：每個入口用種子裡的哪些列呼叫，以及寫入的請求內容（議題 #1789）。
// 請求內容必須過得了格式檢查，否則呼叫停在驗證，走不到後面的交易，測試會假通過；沒有樣本而停在 400 的新入口，測試會直接失敗並指到這裡。

/** 申請連結與簽署連結的代碼格式：43 碼 base64url。用格式合法、查不到的碼，才會真的去查資料庫。 */
const WELL_FORMED_CODE = 'A'.repeat(43);
/** 路徑參數不是資料編號的那幾個。其他的沒有候選資料時用新的編號。 */
export const FIXED_PARAMS: Record<string, string> = { code: WELL_FORMED_CODE, annex: 'repair' };

const PROPERTY = `SELECT DISTINCT ON (p.org_id, n.status, p.rental_unit_id IS NULL) p.org_id, p.id FROM org.properties p
  LEFT JOIN registry.rental_units u ON u.id = p.rental_unit_id LEFT JOIN org.ownership_nodes n ON n.anchor_id = u.anchor_id AND n.org_id = p.org_id`;
/** 從哪個組織看得到哪些案件：主辦的，加上當事人在別的組織的（屋主從自己的組織讀業者的案件）。 */
const SEEN = `(SELECT org_id, id case_id, 1 host FROM org.cases UNION SELECT o.org_id, m.case_id, 2 FROM org.case_members m JOIN control.users u ON u.party_id = m.party_id
  JOIN control.org_memberships o ON o.user_id = u.id AND o.org_id <> m.org_id WHERE m.relation IN ('lessor', 'mandator')) seen`;
const CASE = `SELECT DISTINCT ON (seen.host, c.case_kind, c.state) seen.org_id, c.id FROM org.cases c JOIN ${SEEN} ON seen.case_id = c.id`;

/** 路徑開頭對應的候選資料，由上往下第一個符合的。欄位名是路徑參數的名字，沒有的參數用新的編號。 */
const ROWS: Array<[RegExp, string]> = [
  [/^cases\/\[id\]\/inspections\/\[inspectionId\]\/certificates\/\[certId\]/, `SELECT org_id, case_id id, inspection_id "inspectionId", id "certId" FROM org.inspection_certificates`],
  [/^cases\/\[id\]\/inspections\/\[inspectionId\]/, `SELECT DISTINCT ON (r.kind, r.state, c.case_kind, c.state) r.org_id, r.case_id id, r.id "inspectionId" FROM org.inspection_records r JOIN org.cases c ON c.id = r.case_id`],
  [/^cases\/\[id\]\/documents\/\[documentId\]/, `SELECT DISTINCT ON (requirement_key) org_id, case_id id, document_id "documentId" FROM org.case_documents WHERE document_id IS NOT NULL`],
  [/^cases\/\[id\]\/repairs\/\[repairId\]/, `SELECT DISTINCT ON (seen.host, r.state) seen.org_id, r.case_id id, r.id "repairId" FROM org.repair_records r JOIN ${SEEN} ON seen.case_id = r.case_id`],
  [/^cases\/\[id\]\/brokering/, `SELECT org_id, prerequisite_case_id id, case_id "leaseCaseId" FROM org.case_links WHERE kind = 'brokered_under' LIMIT 6`],
  [/^cases\/\[id\]\/before-start-cancellations\/\[cancellationId\]/, `SELECT org_id, case_id id, id "cancellationId" FROM org.before_start_cancellations`],
  // 還沒起租的自管租賃才能送出；已經有一份在等同意的排後面
  [/^cases\/\[id\]\/before-start-cancellations$/, `SELECT c.org_id, c.id FROM org.cases c WHERE c.case_kind = 'lease' AND c.business_type = 'self_managed' ORDER BY c.term_start DESC NULLS LAST, EXISTS (SELECT 1 FROM org.before_start_cancellations b WHERE b.case_id = c.id) LIMIT 4`],
  [/^cases\/\[id\]\/members\/\[memberId\]/, `SELECT DISTINCT ON (org_id, relation) org_id, case_id id, id "memberId" FROM org.case_members`],
  [/^cases\/\[id\]/, CASE],
  [/^contracts\/\[id\]\/co-owner-consents\/\[consentId\]/, `SELECT org_id, contract_id id, id "consentId" FROM org.co_owner_consents WHERE contract_id IS NOT NULL`],
  // 排序固定：同一種合約有好幾份時，先挑已選簽署方式、最早建立的，才送得出去
  [/^contracts\/\[id\]/, `SELECT DISTINCT ON (contract_type, status) org_id, id FROM org.contracts ORDER BY contract_type, status, signing_method, id`],
  [/^mandate-requests\/\[id\]\/units\/\[unitId\]\/co-owner-consents\/\[consentId\]/, `SELECT org_id, request_id id, rental_unit_id "unitId", id "consentId" FROM org.co_owner_consents WHERE request_id IS NOT NULL`],
  [/^mandate-requests\/\[id\]\/units\/\[unitId\]/, `SELECT DISTINCT ON (owner_org_id, status) owner_org_id org_id, r.id, u.rental_unit_id "unitId" FROM registry.mandate_requests r JOIN registry.mandate_request_units u ON u.request_id = r.id WHERE owner_org_id IS NOT NULL`],
  [/^(mandate-requests|proxy-requests|requests|requests\/proxy)\/\[id\]/, `SELECT DISTINCT ON (o.side, status, kind) o.org org_id, id FROM registry.mandate_requests, LATERAL (VALUES (practice_org_id, 1), (owner_org_id, 2)) o(org, side) WHERE o.org IS NOT NULL`],
  [/^listings\//, `SELECT DISTINCT ON (l.org_id, l.status) l.org_id, l.id, (SELECT p.id FROM org.listing_photos p WHERE p.listing_id = l.id LIMIT 1) "photoId" FROM org.listings l`],
  [/^(properties|registrations)\/\[id\]/, PROPERTY],
  [/^movables\/\[id\]/, `SELECT DISTINCT ON (org_id, status) org_id, id FROM org.movables`],
  [/^payment-accounts\/\[id\]/, `SELECT DISTINCT ON (org_id) org_id, id FROM org.payment_accounts`],
  [/^inquiries\/\[id\]/, `SELECT DISTINCT ON (org_id, status) org_id, id FROM org.listing_inquiries`],
  [/^notifications\/\[id\]/, `SELECT DISTINCT ON (org_id) org_id, id FROM org.notifications`],
  [/^practitioner\/employments\/\[id\]/, `SELECT DISTINCT ON (e.org_id, state) e.org_id, p.id FROM registry.practitioner_employments p JOIN registry.practice_entities e ON e.id = p.entity_id`],
  [/^org\/members\/\[userId\]/, `SELECT org_id, user_id "userId" FROM control.org_memberships`],
  [/^org\/invitations\/\[id\]/, `SELECT org_id, id FROM control.org_invitations`],
  [/^equipment-vocabulary\/categories\/\[id\]/, `SELECT DISTINCT ON (org_id) org_id, id FROM org.movable_categories`],
  [/^equipment-vocabulary\/\[id\]/, `SELECT DISTINCT ON (org_id) org_id, id FROM org.equipment_vocabulary`],
  // 不看某一筆資料的入口：每個組織各試一次（屋主、代管、包租、經紀的權限不同）
  [/^/, `SELECT id org_id FROM control.orgs`],
];

export async function rowsFor(read: Read, name: string): Promise<Row[]> {
  // 屋主端的路徑（owner/cases/[id]）用的是同一批資料
  const path = name.replace(/^owner\//, '');
  return read(ROWS.find(([pattern]) => pattern.test(path))![1]);
}

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function pdf(): Promise<File> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return new File([(await doc.save()) as Uint8Array<ArrayBuffer>], '文件.pdf', { type: 'application/pdf' });
}
async function image(): Promise<File> {
  const bytes = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  return new File([new Uint8Array(bytes)], '照片.jpg', { type: 'image/jpeg' });
}
function form(fields: Record<string, string | File>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}
const notice = (type: NoticeType, decision = 'agree') => ({ decision, version: currentNoticeVersion(type) });
const transcript = async () => form({ file: await pdf(), claimed_owner: '測試', acquired_at: day(-1) });
const consentLetter = async () => form({ file: await pdf(), kind: 'consent_letter', covered_rows: JSON.stringify([{ row_no: 1, holder_masked: '測' }]) });
const draftProperty = () => ({ name: '測試物件', address: '臺北市大安區測試路 1 號', anchor: { key: nextAnchorKey() } });
const listing = { title: '測試刊登', rent: 10000, deposit: 10000 };

type Body = (row: Row, read: Read) => unknown;
const one = async (read: Read, sql: string, params: unknown[]) => (await read<{ id: string }>(sql, params))[0]?.id ?? newUlid();
const employmentOf = (row: Row, read: Read) => one(read, `SELECT p.id FROM registry.practitioner_employments p JOIN registry.practice_entities e ON e.id = p.entity_id WHERE e.org_id = $1`, [row.org_id]);

/** 這個組織登錄裡的一位管理人員，與可以代表執業主體簽章的成員。 */
const manager = async (row: Row, read: Read) =>
  (await read<{ entityId: string; practitionerId: string; partySignerId: string }>(
    `SELECT e.id "entityId", p.id "practitionerId", m.id "partySignerId" FROM registry.practice_entities e JOIN registry.practitioner_employments p ON p.entity_id = e.id
     JOIN control.org_memberships m ON m.org_id = e.org_id AND m.role = 'admin' WHERE e.org_id = $1 AND p.state = 'verified' ORDER BY p.id LIMIT 1`,
    [row.org_id],
  ))[0] ?? { entityId: newUlid(), practitionerId: newUlid(), partySignerId: null };

/** 指派這份合約的執業人員：席位照同一種合約已經指派過的，人選是自己組織登錄裡的。 */
const seat = async (row: Row, read: Read) => {
  const [slot] = await read<{ slot: string }>(
    `SELECT m.slot FROM org.contracts mine JOIN org.contracts same ON same.contract_type = mine.contract_type JOIN org.case_members m ON m.case_id = same.case_id
     WHERE mine.id = $1 AND m.relation = 'practitioner' AND m.slot IS NOT NULL LIMIT 1`,
    [row.id],
  );
  // 查不到席位時給不存在的，回 400，讓測試換下一份合約試；空的清單會直接成功，走不到查登錄的交易
  return [{ slot: slot?.slot ?? '沒有席位', ...(await manager(row, read)) }];
};

/** 起租前解除的紙本同意：這件案件的每一位承租人都簽名。簽名日用台北的今天，和送出日同一天。 */
const paperConsent = async (row: Row, read: Read) => {
  const data = form({ evidence: await pdf(), signedOn: taipeiDateOf(new Date()), confirmed: 'true' });
  for (const { id } of await read<{ id: string }>(`SELECT DISTINCT party_id id FROM org.case_members WHERE case_id = $1 AND relation IN ('lessee', 'co_lessee')`, [row.id])) data.append('signerPartyIds', id);
  return data;
};

/** 寫入的請求內容。沒列的寫入用空的物件。 */
export const BODIES: Record<string, Body> = {
  'POST cases/[id]/before-start-cancellations': () => ({ reason: '測試' }),
  'POST cases/[id]/before-start-cancellations/[cancellationId]/paper-consent': paperConsent,
  'POST cases/[id]/members': () => ({ email: 'co-lessee@example.com', name: '測試共同承租人' }),
  'PATCH cases/[id]/members/[memberId]': () => ({ email: 'replaced@example.com' }),
  'PUT cases/[id]/social-housing': () => ({ value: true, reason: '測試' }),
  'POST cases/[id]/receipts': async (row, read) => ({
    idempotencyKey: newUlid(), purpose: 'rent', amount: 1000, valueDate: day(-1),
    paymentAccountId: await one(read, 'SELECT id FROM org.payment_accounts WHERE org_id = $1', [row.org_id]),
  }),
  'POST cases/[id]/terminate': () => ({ reason: '測試' }),
  'POST cases/[id]/settlement': () => ({ settledOn: day(0), note: '測試' }),
  'POST cases/[id]/sublease-owner-notice/record': () => ({ notifiedOn: day(-1), method: 'registered_mail' }),
  'POST cases/[id]/repair-forwards': () => ({ description: '測試' }),
  'POST cases/[id]/repairs': () => ({ description: '測試' }),
  'PATCH cases/[id]/repairs/[repairId]': () => ({ lessorResponse: '測試' }),
  'POST cases/[id]/repairs/[repairId]/notes': () => ({ body: '測試' }),
  'POST cases/[id]/repairs/[repairId]/photos': async () => form({ photo: await image() }),
  'POST cases/[id]/repairs/[repairId]/transition': () => ({ type: 'start' }),
  'PUT cases/[id]/brokering/[leaseCaseId]/broker': async (row, read) => ({ employment_id: await employmentOf(row, read) }),
  'POST cases/[id]/brokering/[leaseCaseId]/disclosure': async () => form({ file: await pdf() }),
  'POST cases/[id]/inspections/[inspectionId]/demand-notices': () => ({ noticedOn: day(-1), deadlineOn: day(7), method: 'email', content: '測試' }),
  'POST cases/[id]/inspections/[inspectionId]/external-completion': () => ({ completedOn: day(0), note: '測試' }),
  'POST cases/[id]/inspections/[inspectionId]/photos': async () => form({ photo: await image() }),
  'POST cases/[id]/inspections/[inspectionId]/supplements': () => ({ body: '測試', stance: 'note' }),
  'POST cases/[id]/inspections/[inspectionId]/certificates/[certId]/check': async (row, read) => ({ practitioner: await manager(row, read) }),
  'POST cases/[id]/inspections/[inspectionId]/certificates/[certId]/send': async (row, read) => ({ practitioner: await manager(row, read) }),
  'POST cases/[id]/inspections/[inspectionId]/certificates/[certId]/simulate': () => ({ event: 'signed' }),
  'POST contracts': async (row, read) => ({ case_kind: 'lease', property_id: await one(read, 'SELECT id FROM org.properties WHERE org_id = $1', [row.org_id]) }),
  'POST contracts/[id]/void': () => ({ reason: '測試' }),
  'POST contracts/[id]/review-delivery': () => ({ delivered_on: day(0) }),
  'POST contracts/[id]/layout-diagram': async () => form({ diagram: await image() }),
  'PUT contracts/[id]/mandate-items': () => ({ items: [] }),
  'PUT contracts/[id]/practitioners': async (row, read) => ({ assignments: await seat(row, read) }),
  'POST contracts/[id]/co-owner-consents': consentLetter,
  'POST contracts/[id]/co-owner-consents/notice': () => notice('co_owner_consent_pii'),
  'POST mandate-requests': () => ({ kind: 'management' }),
  'POST proxy-requests': () => ({ kind: 'management', owner_name: '測試屋主', draft: draftProperty() }),
  'POST mandate-requests/link/[code]/claim': () => ({ owner_name: '測試屋主' }),
  'POST mandate-requests/[id]/accept': async (row, read) => ({ manager_employment_id: await employmentOf(row, read) }),
  'POST mandate-requests/[id]/confirm-draft': () => ({ consent: 'agree', version: currentNoticeVersion('transcript_id_pii') }),
  'POST mandate-requests/[id]/principal-notice': () => notice('request_principal_sharing'),
  'POST mandate-requests/[id]/submit': async (row, read) => ({ unit_ids: [await one(read, 'SELECT rental_unit_id id FROM org.properties WHERE org_id = $1 AND rental_unit_id IS NOT NULL', [row.org_id])] }),
  'POST mandate-requests/[id]/transcript': transcript,
  'POST mandate-requests/[id]/units/[unitId]/co-owner-consents': consentLetter,
  'POST mandate-requests/[id]/units/[unitId]/co-owner-consents/notice': () => notice('co_owner_consent_pii'),
  'PATCH inquiries/[id]': () => ({ status: 'closed' }),
  'PUT inquiries/[id]/viewing': () => ({ viewing_at: new Date(Date.now() + 86_400_000).toISOString(), viewing_place: '測試' }),
  'PUT listings/[id]': () => listing,
  'POST listings/[id]/photos': async () => form({ photo: await image() }),
  'POST properties/[id]/listing': () => listing,
  'POST equipment-vocabulary/categories': () => ({ name: '測試類別', nature: 'physical' }),
  'POST equipment-vocabulary': async (row, read) => ({ name: '測試設備', category_id: await one(read, 'SELECT id FROM org.movable_categories WHERE org_id = $1', [row.org_id]) }),
  'POST movables': async (row, read) => ({ kind_id: await one(read, 'SELECT id FROM org.equipment_vocabulary WHERE org_id = $1', [row.org_id]) }),
  'PUT movables/[id]/holdings': async (row, read) => ({ holdings: [{ titleholder_id: await one(read, 'SELECT titleholder_id id FROM registry.titleholder_claims WHERE org_id = $1', [row.org_id]), mode: 'sole', share: { num: 1, den: 1 } }] }),
  'POST movables/[id]/photos': async () => form({ photo: await image() }),
  'POST movables/[id]/retire': () => ({ reason: 'scrapped', quantity: 1, confirmed: true }),
  'POST org/members': () => ({ email: 'invited@example.com', role: 'staff' }),
  'PATCH org/members/[userId]': () => ({ role: 'staff' }),
  'POST payment-accounts': () => ({ name: '測試帳戶', holderKind: 'lessor', holderName: '測試', method: 'cash' }),
  'PUT payment-accounts/[id]': () => ({ name: '測試帳戶', holderKind: 'lessor', holderName: '測試', method: 'cash' }),
  'POST practice/licenses': async () => form({ kind: 'management', permitNo: '測試字第 1 號', files: await pdf() }),
  'POST practitioner/certificates': async () =>
    form({ certificateKind: 'rental_housing_manager', certYear: '114', certWord: '測試', certSerial: '1', issuedOn: day(-30), validUntil: day(300), files: await pdf() }),
  'POST practitioner/consent': () => notice('certificate_pii'),
  'POST practitioner/employments': () => ({ certificateId: newUlid(), startedOn: day(-1) }),
  'POST practitioner/employments/[id]/consent-letter': async () => form({ files: await pdf() }),
  'POST properties': draftProperty,
  'PUT properties/[id]': () => ({ name: '測試物件', address: '臺北市大安區測試路 1 號' }),
  'POST properties/[id]/anchor-key': nextAnchorKey,
  'POST properties/[id]/anchor-key/transcript': transcript,
  'POST properties/[id]/ownership': transcript,
  'POST properties/[id]/ownership/consent': () => notice('transcript_id_pii'),
  'PUT properties/[id]/premises': () => ({ mark: {} }),
  'POST properties/[id]/sublet-units': () => ({ label: 'A', confirmed: true }),
  'POST owner/cases/[id]/repairs/[repairId]/transition': () => ({ type: 'start' }),
  'POST titleholders': () => ({ kind: 'natural_person', name: '測試', relation: 'own' }),
};
