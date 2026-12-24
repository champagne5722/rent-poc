import { NEW_CASE_TITLE, newCaseLabel } from '@/components/case-create/CreateCaseDialog';
import { FROM_REQUEST_NOTE } from '@/components/case-create/CreateCaseForm';
import type { FormDialogTemplateProps, FormNotice } from '@/components/reui/templates/FormDialogTemplate';
import type { FormGroupDef, FormValues } from '@/components/reui/templates/form-fields';
import { businessOptions, chooseSource, creationPermissionNotice, mandateSources, masterLeaseSources, sourceKeyOf, type MandateSource, type RequestLite } from '@/lib/case-create/businesses';
import { assetChoices, submitNewCase, type PropertyGroupLite } from '@/lib/case-create/submit';
import { availableCaseKinds, caseKindBlocks, type CaseEntryFacts, type PracticeEligibility } from '@/lib/cases/creation';
import { isRequestSourcedKind, type NewCaseKind } from '@/lib/property-case-entry';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_CASES, prototypeHref } from './prototype-cases';
import { FORM_SITUATIONS, formSituationOf, type FormSituation } from './prototype-form-situations';

// 新增案件對話框的原型（#1354、ADR-0119）：案件列表原型的「新增案件」打開它。資料全是假的，不讀資料庫、不寫入資料。
// 正式的對話框是 components/case-create/CreateCaseDialog.tsx：資產、業務、來源申請三個欄位，規則都在正式的純函式，這裡照它的順序組起來：
//   業務選項與擋下的原因 businessOptions，資產 assetChoices，來源 masterLeaseSources、mandateSources、chooseSource，
//   這件資產能建哪些案件與使用者能排除的原因 availableCaseKinds、caseKindBlocks（伺服端 GET /api/properties/[id] 用的同一份規則），送出 submitNewCase。
// 正式的對話框把這段組合寫在元件裡，沒有抽成純函式，所以這裡照抄同樣的步驟（回報列出，串接時把兩邊合成一份）。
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

/**
 * 還沒選資產就送出時，資產欄位的錯誤。正式系統沒有這句（正式的對話框一律停用送出，CreateCaseDialog），
 * 句型比照登錄物件頁的「請選縣市」。原型不停用送出鈕：可用性規則 F10（不得用停用代替驗證）。
 */
export const ASSET_REQUIRED = '請選資產';
const dateOf = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);

export interface CreateCaseContext {
  /** 唯讀成員是 false。 */
  canCreate?: boolean;
  pending?: boolean;
  /** 送出後伺服端回的原因。 */
  serverNotice?: FormNotice | null;
}

export interface CreateCaseInput {
  body: { propertyId?: string; kind: NewCaseKind; requestId?: string; rentalUnitId?: string };
  /** 送出後要去的案件（案件列表原型的那一件）。 */
  destination: string | null;
}

/** 送出後要去的案件：同一件物件、同一種案件，草稿優先。 */
function destinationOf(assetTitle: string, kind: NewCaseKind): string | null {
  const same = PROTOTYPE_CASES.filter((row) => row.property === assetTitle && row.kind === kind);
  return (same.find((row) => row.state === 'draft') ?? same[0])?.id ?? null;
}

const noticeOf = (blocked: { message: string; next?: { href: string; label: string } } | null): FormNotice | null =>
  blocked ? { message: blocked.message, ...(blocked.next ? { link: { label: blocked.next.label, href: prototypeHref(blocked.next.href) } } : {}) } : null;

/** 對話框目前的樣子。步驟照 CreateCaseDialog 的同名變數。 */
export function createCaseView(raw: FormValues, ctx: CreateCaseContext = {}) {
  const targetId = raw.asset ?? '';
  const target = CHOICES.find((c) => c.id === targetId) ?? null;
  const unitIds = targetId ? (target?.unitIds ?? [targetId]) : null;
  const facts = targetId ? FACTS[targetId] : undefined;
  const options = businessOptions({
    requests: REQUESTS,
    assetId: targetId || null,
    unitIds,
    availableKinds: facts ? availableCaseKinds(facts) : null,
    hostRole: facts?.hostRole ?? null,
    caseBlocks: facts ? caseKindBlocks(facts, NOW) : null,
  });
  const option = options.find((o) => o.kind === raw.kind) ?? options[0]!;
  const kind = option.kind;
  const sources: MandateSource[] = !unitIds ? [] : kind === 'master_lease' ? masterLeaseSources(REQUESTS, unitIds) : kind === 'management' || kind === 'letting_mandate' ? mandateSources(kind, REQUESTS, unitIds) : [];
  const source = chooseSource(sources, raw.source ?? '', undefined);
  const sourceViews = sources.map((s) => {
    const date = `${dateOf(REQUESTS.find((r) => r.id === s.requestId)?.accepted_at) ?? '已'} 接受`;
    return { key: sourceKeyOf(s), label: s.unitName ? `${date}・${s.unitName}` : date, unitCount: s.unitCount, unitName: s.unitName };
  });
  const sourceView = sourceViews.find((x) => x.key === (source ? sourceKeyOf(source) : '')) ?? sourceViews[0];
  const visibleChoices = kind === 'master_lease' ? CHOICES.filter((c) => masterLeaseSources(REQUESTS, c.unitIds).length > 0) : CHOICES;
  const known = kind === 'lease' || kind === 'master_lease' ? (target?.blocked ?? null) : null;
  const preBlocked = creationPermissionNotice(ctx.canCreate) ?? option.blocked ?? known;
  const needsSource = isRequestSourcedKind(kind) && source === null;
  const pending = ctx.pending ?? false;
  const values: FormValues = { asset: targetId, kind, source: source ? sourceKeyOf(source) : '' };

  const fromRequest = kind === 'master_lease' || kind === 'management' || kind === 'letting_mandate';
  const note =
    kind === 'master_lease' && sourceView
      ? `包租案件涵蓋申請在這件資產的 ${sourceView.unitCount} 個租賃單位。`
      : kind === 'management' && sourceView
        ? `委託管理案件涵蓋申請在這件資產的 ${sourceView.unitCount} 個租賃單位。${FROM_REQUEST_NOTE}`
        : kind === 'letting_mandate' && sourceView
          ? `委託租賃案件針對租賃單位「${sourceView.unitName ?? '這個單位'}」。${FROM_REQUEST_NOTE}`
          : kind === 'sublease'
            ? '包租案件的租期會帶入轉租合約，在草稿不能修改。'
            : undefined;

  const groups: FormGroupDef[] = [
    {
      id: 'case',
      rows: [
        [{ kind: 'select', name: 'asset', label: '資產', required: ASSET_REQUIRED, placeholder: '選擇資產', options: visibleChoices.map((c) => ({ value: c.id, label: c.blocked ? `${c.title}（尚未核對）` : c.title })) }],
        [{ kind: 'select', name: 'kind', label: '業務', options: options.map((o) => ({ value: o.kind, label: o.label })), disabled: options.length < 2 }],
        [{ kind: 'select', name: 'source', label: '來源申請', options: sourceViews.map((x) => ({ value: x.key, label: x.label })), hidden: !(fromRequest && sourceViews.length > 1) }],
      ],
    },
  ];

  const mandateKind = kind === 'management' || kind === 'letting_mandate';
  const propertyId = kind === 'master_lease' && source ? source.propertyId : targetId;
  // 還沒選資產時送出鈕仍可按：按下後資產欄位顯示錯誤（FormDialogTemplate）。已知會被擋下的組合才停用
  const canSubmit = !pending && preBlocked === null && !needsSource;
  return {
    title: NEW_CASE_TITLE,
    description: '建立後進入合約草稿，在草稿填寫內容。',
    groups,
    values,
    note,
    notice: ctx.serverNotice ?? noticeOf(preBlocked),
    submitLabel: pending ? '新增中' : newCaseLabel(option.label),
    canSubmit,
    input: canSubmit && targetId
      ? ({
          body: mandateKind ? { kind, requestId: source?.requestId, rentalUnitId: source?.rentalUnitId } : { propertyId, kind, requestId: source?.requestId },
          destination: destinationOf(target?.title ?? '', kind),
        } satisfies CreateCaseInput)
      : null,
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
  return { kind: 'failed', notice: noticeOf(result.next ? { message: result.message, next: result.next } : { message: result.message })! };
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
export function createCaseDialog(state: string | string[] | undefined, open: boolean): { label: string; dialog: Omit<FormDialogTemplateProps, 'trigger'> } {
  const start = createCaseStart(state);
  const ctx = { canCreate: start.canCreate };
  return {
    label: NEW_CASE_TITLE,
    dialog: {
      idPrefix: 'create-case',
      defaultOpen: open,
      closeHref: open ? CASES_PROTOTYPE_HREF : undefined,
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
