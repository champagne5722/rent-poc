import type { FormDialogTemplateProps, FormNotice } from '@/components/reui/templates/FormDialogTemplate';
import type { FormValues } from '@/components/reui/templates/form-fields';
import type { RequestLite } from '@/lib/case-create/businesses';
import { NEW_CASE_TITLE, createCaseFormView, type CreateCaseData, type NewCaseBody } from '@/lib/case-create/dialog-state';
import { assetChoices, submitNewCase, type PropertyGroupLite } from '@/lib/case-create/submit';
import { availableCaseKinds, caseKindBlocks, type CaseEntryFacts, type PracticeEligibility } from '@/lib/cases/creation';
import type { NewCaseKind } from '@/lib/property-case-entry';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_CASES, prototypeHref } from './prototype-cases';
import { FORM_SITUATIONS, formSituationOf, type FormSituation } from './prototype-form-situations';

// 新增案件對話框的原型（#1354、ADR-0119）：案件列表原型的「新增案件」打開它。資料全是假的，不讀資料庫、不寫入資料。
// 欄位、選項、原因與送出的組合和正式的對話框同一份（lib/case-create/dialog-state.ts 的 createCaseFormView，#1392），這裡只給假資料：
//   資產 assetChoices，這件資產能建哪些案件與使用者能排除的原因 availableCaseKinds、caseKindBlocks（伺服端 GET /api/properties/[id] 用的同一份規則），送出 submitNewCase。
// 送出成功時正式頁到合約草稿（/contracts/<id>）；原型到那一件案件的詳情原型（專案指示，#1354 的派工單）。

/** 原型的「今天」：和案件詳情的原型同一天。 */
const NOW = new Date('2026-12-24T04:00:00Z');
const ORG = 'org-anxin';

/** 假的資產：地址和案件列表原型的物件相同，送出後才有案件可去。 */
export const CREATE_CASE_ASSETS: readonly PropertyGroupLite[] = [
  { id: 'asset-1', address: '林森北路 380 號 12 樓', verification_status: 'verified' },
  { id: 'asset-2', address: '南京東路五段 250 號 9 樓', verification_status: 'verified' },
  { id: 'asset-3', address: '新竹市東區光復路二段 101 號 11 樓', verification_status: 'verified', units: [{ id: 'unit-3' }] },
  { id: 'asset-4', address: '臺中市西屯區市政路 500 號 18 樓', verification_status: 'verified', units: [{ id: 'unit-4a' }, { id: 'unit-4b' }] },
  { id: 'asset-5', address: '民生東路二段 88 號 3 樓之 2', verification_status: 'verified' },
  { id: 'asset-6', address: '長安東路一段 18 號 6 樓', verification_status: 'pending_verification' },
];

/** 假的申請（GET /api/mandate-requests 的形狀）：已接受的委託管理、委託租賃（涵蓋兩個租賃單位）與住宅包租申請各一份。 */
const REQUESTS: readonly RequestLite[] = [
  { id: 'req-1', kind: 'management', status: 'accepted', accepted_at: '2026-11-02T02:00:00Z', units: [{ property_id: 'unit-3', rental_unit_id: 'ru-3' }] },
  {
    id: 'req-2',
    kind: 'letting_mandate',
    status: 'accepted',
    accepted_at: '2026-11-15T02:00:00Z',
    units: [
      { property_id: 'unit-4a', rental_unit_id: 'ru-4a', name: 'A 房' },
      { property_id: 'unit-4b', rental_unit_id: 'ru-4b', name: 'B 房' },
    ],
  },
  { id: 'req-3', kind: 'master_lease', status: 'accepted', accepted_at: '2026-10-20T02:00:00Z', units: [{ property_id: 'asset-5', rental_unit_id: 'ru-5' }] },
];

const PRACTICE: PracticeEligibility = { licenses: { management: 'verified', master_lease: 'verified', brokerage: 'verified' }, hasSignableManager: true, hasSignableBroker: true };
const mandate = (state: 'draft' | 'active') => ({ id: 'mandate', state, termEnd: '2028-12-31', coversRentalUnit: true });

/** 每件資產在伺服端看到的事實（業者的組織）。案件列表原型裡這幾件物件的案件就是這些事實的來源。 */
const FACTS: Readonly<Record<string, CaseEntryFacts>> = {
  'asset-1': { orgId: ORG, hostRole: 'practice', verified: true, practice: PRACTICE, mandateCase: mandate('active'), masterLeaseCase: null },
  'asset-2': { orgId: ORG, hostRole: 'practice', verified: true, practice: PRACTICE, mandateCase: mandate('active'), masterLeaseCase: null },
  // 委託管理案件還是草稿：代管的租賃案件建不成
  'asset-3': { orgId: ORG, hostRole: 'practice', verified: true, practice: PRACTICE, mandateCase: mandate('draft'), masterLeaseCase: null },
  'asset-4': { orgId: ORG, hostRole: 'practice', verified: true, practice: PRACTICE, mandateCase: null, masterLeaseCase: null },
  // 包租案件還在簽署中：轉租建不成
  'asset-5': {
    orgId: ORG,
    hostRole: 'practice',
    verified: true,
    practice: PRACTICE,
    mandateCase: null,
    masterLeaseCase: { id: 'case-3', orgId: ORG, state: 'signing', coversRentalUnit: true, ownerPartyId: 'owner', leaseStart: '2027-01-15', leaseEnd: '2030-01-14' },
  },
  'asset-6': { orgId: ORG, hostRole: 'practice', verified: false, practice: PRACTICE, mandateCase: null, masterLeaseCase: null },
};

const CHOICES = assetChoices(CREATE_CASE_ASSETS);

export { ASSET_REQUIRED } from '@/lib/case-create/dialog-state';

export interface CreateCaseContext {
  /** 唯讀成員是 false。 */
  canCreate?: boolean;
  pending?: boolean;
  /** 送出後伺服端回的原因。 */
  serverNotice?: FormNotice | null;
}

export interface CreateCaseInput {
  body: NewCaseBody;
  /** 送出後要去的案件（案件列表原型的那一件）。 */
  destination: string | null;
}

/** 送出後要去的案件：同一件物件、同一種案件，草稿優先。 */
function destinationOf(assetTitle: string, kind: NewCaseKind): string | null {
  const same = PROTOTYPE_CASES.filter((row) => row.property === assetTitle && row.kind === kind);
  return (same.find((row) => row.state === 'draft') ?? same[0])?.id ?? null;
}

/** 選了這件資產時，原型的「伺服器」回的事實（正式頁打 GET /api/properties/[id]）。 */
function prototypeData(assetId: string, canCreate: boolean | undefined): CreateCaseData {
  const facts = FACTS[assetId];
  return {
    choices: CHOICES,
    requests: REQUESTS,
    canCreate,
    assetFacts: facts ? { id: assetId, availableKinds: availableCaseKinds(facts), hostRole: facts.hostRole, caseBlocks: caseKindBlocks(facts, NOW) } : null,
  };
}

/** 對話框目前的樣子：正式的組合規則加上假資料；去處換成原型裡的位置。 */
export function createCaseView(raw: FormValues, ctx: CreateCaseContext = {}) {
  const { body, state, ...view } = createCaseFormView(prototypeData(raw.asset ?? '', ctx.canCreate), raw, { pending: ctx.pending ?? false, notice: ctx.serverNotice ?? null }, prototypeHref);
  return {
    ...view,
    input: body ? ({ body, destination: destinationOf(state.target?.title ?? '', state.kind) } satisfies CreateCaseInput) : null,
  };
}

/** 原型的「伺服器」：成功時回要去的案件，失敗時連不上（正式的對話框顯示「網路連線失敗，請檢查連線後再試」）。 */
const fakeFetch = (outcome: 'ok' | 'fail', id: string): typeof fetch =>
  (async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (outcome === 'fail') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ data: { id } }), { status: 201 });
  }) as typeof fetch;

/** 送出：正式的 submitNewCase，成功的去處換成案件詳情的原型。 */
export async function submitPrototypeCase(input: CreateCaseInput, outcome: 'ok' | 'fail'): Promise<{ kind: 'done'; href: string } | { kind: 'failed'; notice: FormNotice }> {
  const id = input.destination ?? '';
  const result = await submitNewCase(input.body, fakeFetch(outcome, id));
  if (result.ok) return { kind: 'done', href: `${CASES_PROTOTYPE_HREF}/${encodeURIComponent(id)}` };
  return { kind: 'failed', notice: { message: result.message, ...(result.next ? { link: { label: result.next.label, href: prototypeHref(result.next.href) } } : {}) } };
}

// ---- 原型的狀況 ----

export const CREATE_CASE_SITUATIONS: readonly FormSituation[] = FORM_SITUATIONS.map((s) => s.id);
export const CREATE_CASE_SITUATION_OPTIONS = FORM_SITUATIONS;

/** 打開時的樣子。送出失敗的原因是 submitNewCase 連不上時的那一句。 */
export function createCaseStart(param?: string | string[]): { situation: FormSituation; values: FormValues; pending: boolean; canCreate: boolean; serverNotice: FormNotice | null } {
  const situation = formSituationOf(param);
  const filled = { asset: 'asset-1', kind: 'lease', source: '' };
  switch (situation) {
    case 'invalid':
      return { situation, values: { asset: 'asset-6', kind: 'lease', source: '' }, pending: false, canCreate: true, serverNotice: null };
    case 'submitting':
      return { situation, values: filled, pending: true, canCreate: true, serverNotice: null };
    case 'failed':
      return { situation, values: filled, pending: false, canCreate: true, serverNotice: { message: '網路連線失敗，請檢查連線後再試' } };
    case 'forbidden':
      return { situation, values: { asset: '', kind: 'lease', source: '' }, pending: false, canCreate: false, serverNotice: null };
    default:
      return { situation, values: { asset: '', kind: 'lease', source: '' }, pending: false, canCreate: true, serverNotice: null };
  }
}

/**
 * 案件列表原型的「新增案件」對話框（FormDialogTemplate 的資料）。state 是對話框的狀況；open 是一進來就打開（/cases/new）。
 * 送出失敗的狀況：再送一次也失敗，看得到原因。
 */
export function createCaseDialog(state: string | string[] | undefined, open: boolean, listHref: string = CASES_PROTOTYPE_HREF): { label: string; dialog: Omit<FormDialogTemplateProps, 'trigger'> } {
  const start = createCaseStart(state);
  const ctx = { canCreate: start.canCreate };
  return {
    label: NEW_CASE_TITLE,
    dialog: {
      idPrefix: 'create-case',
      defaultOpen: open,
      // 關掉後回到打開它的那個列表（屋主看的列表帶 viewer=owner）
      closeHref: open ? listHref : undefined,
      start: { values: start.values, pending: start.pending, notice: start.serverNotice },
      view: (values, { pending, notice }) => createCaseView(values, { ...ctx, pending, serverNotice: notice }),
      submit: async (values) => {
        const { input } = createCaseView(values, ctx);
        return input ? submitPrototypeCase(input, start.situation === 'failed' ? 'fail' : 'ok') : { kind: 'failed', notice: { message: '建立失敗，請再試一次' } };
      },
      cancel: '取消',
    },
  };
}
