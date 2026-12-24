import type { DetailConfirm, DetailItem, DetailSection, DetailState } from '@/components/reui/templates/DashboardDetailTemplate';
import type { FormValues } from '@/components/reui/templates/form-fields';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { VOID_DIALOG_WARNING } from '@/components/contract-doc/DocActionButtons';
import { SEND_TEXT } from '@/components/contract-doc/SendActions';
import { DOC_ACTION_LABELS } from '@/lib/contract-doc/actions';
import { RESEND_TEXT } from '@/lib/contract-doc/sign-actions';
import { contractEventActorLabel, contractEventTypeLabel } from '@/lib/contract-detail';
import { signerRoleTitle } from '@/lib/labels';
import { LEASE_FEE_ITEM_LABELS } from '@/lib/lease-family-terms';
import { LEASE_SCOPE_TEXT } from '@/lib/labels/lease-family-labels';
import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import { REVIEW_DELIVERY_TEXT } from '@/lib/labels/review-period-labels';
import { NAV_LABEL, backTo } from '@/lib/nav/labels';
import { SIGN_LINK_TEXT } from '@/lib/sign-link/copy-sign-link';
import { statusPresentation } from '@/lib/status-presentation';
import { currentTemplate, unreviewedNotice } from '@/lib/template-registry';
import type { ContractEventType, ContractStatus } from '@/lib/types';
import { CASES_PROTOTYPE_HREF, PROTOTYPE_MARK, prototypeShell, viewerOfCase } from './prototype-cases';
import { contractCaseOf, contractDocHref, contractDraftHref, type ContractCase } from './prototype-contract-case';
import { contractDraftGroups, draftBlockers, draftFieldId, emptyValues, equipmentOf, longValues, missingValues, readyValues, tenantRepairItems, termDays, type ContractParams } from './prototype-contract-draft';

// 屋主自租的合約文件頁原型（#1468、ADR-0119）：住宅租賃契約書，詳情的版型（DashboardDetailTemplate）。資料全是假的，不讀資料庫、不寫入資料。
// 屋主（出租人）自己和承租人簽，沒有業者與執業人員：簽署人是承租人、出租人兩位，依序簽。
// 名稱取自正式系統：狀態（status-presentation.ts 帶法定稱謂）、下一步的標題（lib/contract-doc/derive.ts 的 nextStepOf）、
// 簽署人的狀態字（derive.ts 的 SIGN_STATUS_LABEL）、動作（lib/contract-doc/actions.ts）、送簽（SendActions.tsx）、撤回（DocActionButtons.tsx）、
// 重寄與簽署連結（sign-actions.ts、sign-link/copy-sign-link.ts）、合約歷程（contract-detail.ts）、範本（template-registry.ts）。
// 契約內容與送簽前還差都取自擬約頁的同一份假資料（prototype-contract-draft.ts），兩頁是同一個來源。
// 等待簽名的推進（承租人簽了、出租人簽了、有人拒簽）不做假的簽署畫面，由標示列的「切換合約狀態」切換。

const PROTOTYPE_NOTE = '這是原型，沒有寫入資料。';
const SENT_ON = '2026-12-20';
const TENANT_SIGNED_ON = '2026-12-21';
const LANDLORD_SIGNED_ON = '2026-12-22';
const DECLINE_REASON = '想再談租金與付款日';
const LANDLORD_EMAIL = 'landlord@example.com';

/** 標示列的「切換合約狀態」：七筆假資料，一種狀態一筆，草稿分還差幾項與可以送簽。 */
const SAMPLES = [
  { id: 'draft-missing', status: 'draft', label: '草稿還差幾項' },
  { id: 'draft-ready', status: 'draft', label: '草稿可以送簽' },
  { id: 'awaiting-tenant', status: 'awaiting_tenant' },
  { id: 'awaiting-landlord', status: 'awaiting_landlord' },
  { id: 'completed', status: 'completed' },
  { id: 'declined', status: 'declined' },
  { id: 'voided', status: 'voided' },
] as const satisfies readonly { id: string; status: ContractStatus; label?: string }[];
type Sample = (typeof SAMPLES)[number];
type SampleId = Sample['id'];
export const CONTRACT_SAMPLES: readonly SampleId[] = SAMPLES.map((s) => s.id);
const statusOf = (status: ContractStatus) => statusPresentation('contract', status, { contractType: 'lease' });
const sampleLabel = (s: Sample) => ('label' in s ? s.label : statusOf(s.status).label);

const SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'empty', label: '欄位沒有值' },
  { id: 'long', label: '資料很長' },
  { id: 'forbidden', label: '沒有權限' },
  { id: 'missing', label: '找不到' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '載入失敗' },
] as const;
type Situation = (typeof SITUATIONS)[number]['id'];
export const CONTRACT_DOC_SITUATIONS: readonly Situation[] = SITUATIONS.map((s) => s.id);

// 簽署人的狀態字：lib/contract-doc/derive.ts 的 SIGN_STATUS_LABEL
const SIGN_STATUS = { signed: '已簽署', current: '輪到簽署', waiting: '等待前面的人', declined: '已拒簽' } as const;
type SignStatus = keyof typeof SIGN_STATUS;
const SIGN_TONE = { signed: 'done', current: 'current', waiting: 'todo', declined: 'error' } as const;

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
const money = (raw: string | undefined) => (raw && Number.isFinite(Number(raw)) ? `NT$ ${Number(raw).toLocaleString('en-US')}` : '');
const range = (from: string | undefined, to: string | undefined) => (from && to ? `${from} 至 ${to}` : '');
const methodLabel = (method: string | undefined) => (method === 'online' ? SIGNING_METHOD_TEXT.online : method === 'paper' ? SIGNING_METHOD_TEXT.paper : '');
const join = (parts: readonly (string | undefined)[], sep = '：') => parts.filter(Boolean).join(sep);

const ALL_FIELDS = contractDraftGroups().flatMap((g) => g.rows.flat());
/** 選項欄位的值換成畫面上的字（取自擬約頁的選項，同一份定義）。 */
export function choiceLabel(values: FormValues, name: string): string {
  const field = ALL_FIELDS.find((f) => f.name === name);
  const raw = values[name] ?? '';
  if (!field || (field.kind !== 'radio' && field.kind !== 'checks' && field.kind !== 'select')) return raw;
  const opts = typeof field.options === 'function' ? field.options(values) : field.options;
  return raw
    .split(',')
    .filter(Boolean)
    .map((v) => opts.find((o) => o.value === v)?.label ?? v)
    .join('、');
}

interface Signer {
  order: number;
  role: string;
  name: string;
  email: string;
  status: SignStatus;
  signedOn: string | null;
}

/** 屋主自租的簽署順序：承租人先簽，出租人後簽（合約狀態「待承租人簽」之後是「待出租人簽」）。 */
function signersOf(c: ContractCase, status: ContractStatus, values: FormValues): Signer[] {
  const states: Record<ContractStatus, [SignStatus, SignStatus]> = {
    draft: ['waiting', 'waiting'],
    awaiting_tenant: ['current', 'waiting'],
    awaiting_practitioner: ['signed', 'waiting'],
    awaiting_landlord: ['signed', 'current'],
    completed: ['signed', 'signed'],
    declined: ['declined', 'waiting'],
    voided: ['current', 'waiting'],
  };
  const [t, l] = states[status];
  return [
    { order: 1, role: signerRoleTitle('party_b', 'lease'), name: values.tenantName || c.tenant, email: values.tenantEmail || '', status: t, signedOn: t === 'signed' ? TENANT_SIGNED_ON : null },
    { order: 2, role: signerRoleTitle('party_a', 'lease'), name: values.landlordName || c.landlord, email: LANDLORD_EMAIL, status: l, signedOn: l === 'signed' ? LANDLORD_SIGNED_ON : null },
  ];
}

type Event = { on: string; time: string; type: ContractEventType; actor: string; note?: string };
function eventsOf(status: ContractStatus, long: boolean): Event[] {
  const created: Event = { on: '2026-12-16', time: '10:12', type: 'created', actor: 'landlord' };
  // 資料很多：送簽又撤回 12 次，每次的撤回原因都很長
  const cycles: Event[] = long
    ? Array.from({ length: 12 }, (_, i): Event[] => [
        { on: '2026-12-17', time: `${String(9 + (i % 9)).padStart(2, '0')}:0${i % 6}`, type: 'sent', actor: 'landlord' },
        { on: '2026-12-17', time: `${String(9 + (i % 9)).padStart(2, '0')}:3${i % 6}`, type: 'voided', actor: 'landlord', note: `第 ${i + 1} 次撤回：承租人要求把付款日從每月 5 日改成每月 10 日，並在其他約定加註冷氣清洗由出租人每年安排一次，雙方同意後重新擬約。` },
      ]).flat()
    : [];
  const sent: Event = { on: SENT_ON, time: '14:30', type: 'sent', actor: 'landlord' };
  const tenantSigned: Event = { on: TENANT_SIGNED_ON, time: '20:05', type: 'signer_signed', actor: 'party_b' };
  const byStatus: Record<ContractStatus, Event[]> = {
    draft: [],
    awaiting_tenant: [sent],
    awaiting_practitioner: [sent, tenantSigned],
    awaiting_landlord: [sent, tenantSigned],
    completed: [sent, tenantSigned, { on: LANDLORD_SIGNED_ON, time: '09:41', type: 'signer_signed', actor: 'party_a' }, { on: LANDLORD_SIGNED_ON, time: '09:41', type: 'completed', actor: 'system' }],
    declined: [sent, { on: TENANT_SIGNED_ON, time: '20:05', type: 'declined', actor: 'party_b', note: DECLINE_REASON }],
    voided: [sent, { on: TENANT_SIGNED_ON, time: '11:20', type: 'voided', actor: 'landlord', note: '承租人要求改付款日' }, { on: TENANT_SIGNED_ON, time: '11:22', type: 'copied', actor: 'landlord' }],
  };
  return [created, ...cycles, ...byStatus[status]];
}

/** 附件一與附件三的簽章狀態，跟著契約的狀態。 */
const ANNEX_TODO = { meta: '送簽後由出租人與承租人簽章', tone: 'todo' } as const;
const ANNEX_SIGNING = { meta: '簽署中', tone: 'current' } as const;
const ANNEX_STATE: Record<ContractStatus, { meta: string; tone: 'todo' | 'current' | 'done' }> = {
  draft: ANNEX_TODO,
  awaiting_tenant: ANNEX_SIGNING,
  awaiting_practitioner: ANNEX_SIGNING,
  awaiting_landlord: ANNEX_SIGNING,
  completed: { meta: '出租人與承租人已簽章', tone: 'done' },
  declined: { meta: '沒有簽完', tone: 'todo' },
  voided: { meta: '沒有簽完', tone: 'todo' },
};

/** 車位的數量：汽車與機車各幾個，0 個的不寫。 */
function parkingCounts(values: FormValues): string | undefined {
  const parts = [
    ['汽車停車位', values.carCount],
    ['機車停車位', values.scooterCount],
  ].flatMap(([label, n]) => (Number(n) > 0 ? [`${label} ${Number(n)} 個`] : []));
  return parts.length > 0 ? parts.join('、') : undefined;
}

const pairs = (id: string, list: readonly (readonly [string, string | undefined])[]) => ({ id, pairs: list.map(([label, value]) => ({ label, value: value ?? '' })) });

/** 契約內容：條文的約定照擬約頁的欄位，附件寫附件一與附件三的內容。分區至多 5 個（backoffice-ui 的詳情規則）。 */
function contentSections(values: FormValues, long: boolean, status: ContractStatus): DetailSection[] {
  // 附件和契約一起簽：草稿還沒簽，簽署中是簽署中，已完成是雙方都簽了；拒簽與撤回沒有簽完
  const annex = ANNEX_STATE[status];
  const equipment = equipmentOf(long);
  const tenantItems = tenantRepairItems(values, equipment).map((e) => e.name);
  const v = (name: string) => values[name];
  const feeLine = (key: keyof typeof LEASE_FEE_ITEM_LABELS) => [LEASE_FEE_ITEM_LABELS[key], join([choiceLabel(values, `fee.${key}`), v(`fee.${key}.other`)])] as const;
  return [
    {
      id: 'parties',
      title: '當事人',
      block: {
        kind: 'pairs',
        groups: [
          pairs('landlord', [['出租人', v('landlordName')], ['戶籍地址', v('landlordRegisteredAddress')], ['通訊地址', v('landlordMailingAddress')], ['聯絡電話', v('landlordPhone')]]),
          pairs('tenant', [['承租人', v('tenantName')], ['Email', v('tenantEmail')], ['戶籍地址', v('tenantRegisteredAddress')], ['通訊地址', v('tenantMailingAddress')], ['聯絡電話', v('tenantPhone')]]),
        ],
      },
    },
    {
      id: 'property',
      title: '租賃標的',
      block: {
        kind: 'pairs',
        groups: [
          pairs('property', [
            ['門牌', v('propertyAddress')],
            ['基地坐落', join([v('landSection'), v('landSubSection'), v('landNo') ? `${v('landNo')} 地號` : undefined], ' ')],
            ['專有部分建號', v('buildingNo')],
            ['權利範圍', v('rightsScope')],
            ['專有部分面積共計', v('area') ? `${v('area')} 平方公尺` : ''],
            [LEASE_SCOPE_TEXT.scopeLabel, join([choiceLabel(values, 'leaseScope'), v('scopeNote')])],
            ['車位', join([choiceLabel(values, 'parking'), v('parking') === 'yes' ? parkingCounts(values) : undefined], '，')],
            ['他項權利', choiceLabel(values, 'encumbrance')],
            ['查封登記', choiceLabel(values, 'seizure')],
          ]),
        ],
      },
    },
    {
      id: 'money',
      title: '租期、租金與費用',
      block: {
        kind: 'pairs',
        groups: [
          pairs('term', [
            ['租賃期間', range(v('startDate'), v('endDate'))],
            ['每月租金', money(v('rent'))],
            ['每月付款日', v('payDay') ? `每月 ${v('payDay')} 日前` : ''],
            ['租金支付方式', join([choiceLabel(values, 'payMethod'), v('payMethod') === 'transfer' ? join([v('payBank'), v('payAccountName')], '，') : v('payOther')])],
            ['押金', money(v('deposit'))],
          ]),
          pairs('fees', [
            feeLine('management'),
            feeLine('water'),
            [LEASE_FEE_ITEM_LABELS.electricity, join([choiceLabel(values, 'fee.electricity'), choiceLabel(values, 'fee.electricity.billing')], '，')],
            feeLine('gas'),
            feeLine('internet'),
            ['其他費用', v('otherFees') || '無'],
            ['稅費', '房屋稅、地價稅由出租人負擔'],
          ]),
        ],
      },
    },
    {
      id: 'terms',
      title: '約定事項',
      block: {
        kind: 'pairs',
        groups: [
          pairs('terms', [
            ['室內裝修的返還方式', join([choiceLabel(values, 'interiorReturn'), v('interiorReturnNote')])],
            ['得否任意終止租約', choiceLabel(values, 'terminable')],
            ['電子方式通知', join([choiceLabel(values, 'eNotice'), choiceLabel(values, 'eNoticeWays')])],
            ['公證', choiceLabel(values, 'notarize')],
            ['其他約定事項', v('extra') || '無'],
          ]),
        ],
      },
    },
    {
      id: 'annexes',
      title: '附件',
      block: {
        kind: 'items',
        items: [
          { id: 'annex1', title: '附件一　租賃標的現況確認書', note: `附屬設備：${equipment.map((e) => `${e.name}（${e.quantity}）`).join('、')}`, meta: annex.meta, tone: annex.tone },
          { id: 'annex3', title: '附件三　承租人負責修繕項目及範圍確認書', note: tenantItems.length > 0 ? `由承租人修：${tenantItems.join('、')}。沒有列出的由出租人修繕。` : '沒有由承租人修的項目，全部由出租人修繕。', meta: annex.meta, tone: annex.tone },
        ],
      },
    },
  ];
}

export function contractDocPrototype(segment: string, params: ContractParams = {}): PrototypeTemplateProps {
  const situation: Situation = SITUATIONS.find((s) => s.id === one(params.state))?.id ?? 'normal';
  const sample: Sample = SAMPLES.find((s) => s.id === one(params.contract)) ?? SAMPLES[0];
  const methodParam = one(params.method);
  const c = contractCaseOf(segment);
  const query = (contract: SampleId, extra: Record<string, string> = {}) => new URLSearchParams({ contract, ...(situation === 'normal' ? {} : { state: situation }), ...extra }).toString();
  const docHref = (contract: SampleId, extra: Record<string, string> = {}) => contractDocHref(segment, query(contract, extra));
  const situationHref = (id: Situation) => contractDocHref(segment, new URLSearchParams({ contract: sample.id, ...(id === 'normal' ? {} : { state: id }) }).toString());
  const situations = [
    { label: '切換合約狀態', current: sample.id, options: SAMPLES.map((s) => ({ id: s.id, label: sampleLabel(s), href: docHref(s.id) })), showLabel: true },
    { label: '切換要看的狀況', current: situation, options: SITUATIONS.map((s) => ({ ...s, href: situationHref(s.id) })), showLabel: true },
  ];
  // 外框的身分跟著案件：屋主自租的案件由屋主本人看
  const base = { mark: PROTOTYPE_MARK, shell: prototypeShell('cases', c ? viewerOfCase(c.caseId) : 'practice'), situations };
  if (!c || situation === 'missing') {
    const back = c ? { label: '返回案件詳情', href: c.caseHref } : { label: backTo(NAV_LABEL.cases), href: CASES_PROTOTYPE_HREF };
    const missing: DetailState = { kind: 'unavailable', title: '找不到合約', text: '這份合約不存在，或你不是這個案件的成員。請回到案件詳情選擇文件。', back };
    return { ...base, title: '找不到合約', parent: c ? { label: c.assetTitle, href: c.caseHref } : { label: NAV_LABEL.cases, href: CASES_PROTOTYPE_HREF }, detail: { state: missing } };
  }
  const parent = { label: c.assetTitle, href: c.caseHref };
  if (situation === 'forbidden') return { ...base, title: c.documentName, parent, detail: { state: { kind: 'unavailable', title: c.documentName, text: '目前的身分沒有查看這份合約的權限。請從左上角切換身分。', back: { label: '返回案件詳情', href: c.caseHref } } } };
  if (situation === 'loading') return { ...base, title: c.documentName, parent, detail: { state: { kind: 'loading' } } };
  if (situation === 'error') return { ...base, title: c.documentName, parent, detail: { state: { kind: 'error', text: '合約讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry: { label: '重新載入', href: docHref(sample.id) } } } };

  const long = situation === 'long';
  const status: ContractStatus = sample.status;
  const filled = situation === 'empty' ? emptyValues(c) : long ? longValues(c) : sample.id === 'draft-missing' ? missingValues(c) : readyValues(c);
  // 從擬約頁回來時帶著選的簽署方式
  const values: FormValues = methodParam === 'online' || methodParam === 'paper' ? { ...filled, signingMethod: methodParam } : filled;
  const groups = contractDraftGroups(equipmentOf(long));
  const blockers = status === 'draft' ? draftBlockers(groups, values) : [];
  const draftQuery = new URLSearchParams({ contract: blockers.length === 0 ? 'draft-ready' : 'draft-missing', ...(methodParam ? { method: methodParam } : {}), ...(situation === 'normal' ? {} : situation === 'empty' || situation === 'long' ? { state: situation } : {}) }).toString();
  const editHref = contractDraftHref(segment, draftQuery);
  const blockerItems = blockers.map((b) => ({ id: b.key, text: b.text, href: `${editHref}#${draftFieldId(b.field)}` }));
  const signers = signersOf(c, status, values);
  const state = statusOf(status);

  // 下一步：標題照正式文件頁（derive.ts 的 nextStepOf）。只寫要做什麼，不寫負責人與輪到誰（ADR-0119 決議 8）；輪到誰寫在「簽署狀態」的簽署人清單
  const lead = (() => {
    switch (status) {
      case 'draft':
        return blockers.length > 0
          ? { headline: '草稿，還沒送簽', detail: `${SEND_TEXT.blockersHeading} ${blockers.length} 項：`, items: blockerItems, link: { label: DOC_ACTION_LABELS.edit, href: editHref } }
          : { headline: '草稿，還沒送簽', detail: '送簽前的檢查都通過了，可以送簽。', link: { label: DOC_ACTION_LABELS.edit, href: editHref } };
      case 'completed':
        return { headline: '已完成，所有簽署人都已簽署', detail: '雙方都簽完，契約生效。', link: { label: '返回案件詳情', href: c.caseHref } };
      case 'voided':
        return { headline: '已撤回，要修改請複製為新草稿' };
      case 'declined':
        return { headline: `${signerRoleTitle('party_b', 'lease')}已拒簽：${DECLINE_REASON}` };
      default:
        // 案件詳情原型的同一句（「等簽署完成」）：不寫現在輪到誰
        return { headline: '等簽署完成' };
    }
  })();

  const method = values.signingMethod;
  // 確認對話框的三列照正式頁的 SendConfirmSummary：合約、簽署方式、簽署順序，都是標籤加值
  const sendPairs = [
    { label: '合約', value: c.documentName },
    { label: SEND_TEXT.methodHeading, value: method === 'paper' ? SEND_TEXT.methodPaper : SEND_TEXT.methodOnline },
    { label: SEND_TEXT.orderHeading, value: signers.map((s) => `${s.order}. ${s.role} ${s.name}`) },
  ];
  const action: DetailConfirm | undefined =
    status === 'draft'
      ? {
          label: DOC_ACTION_LABELS.send,
          variant: 'primary',
          blocked: blockers.length > 0 ? { title: `還不能送簽：${SEND_TEXT.blockersHeading} ${blockers.length} 項，清單在「下一步」。` } : undefined,
          dialog: { title: SEND_TEXT.title(c.documentName), description: SEND_TEXT.warning, pairs: sendPairs, lines: method === 'paper' ? [SEND_TEXT.paperAfter] : undefined, confirm: SEND_TEXT.confirm, cancel: SEND_TEXT.cancel },
          result: `已送簽「${c.documentName}」。${PROTOTYPE_NOTE}`,
          href: docHref('awaiting-tenant', { sent: '1' }),
        }
      : status === 'declined' || status === 'voided'
        ? { label: DOC_ACTION_LABELS.copy, variant: 'primary', result: `已複製為新草稿。${PROTOTYPE_NOTE}`, href: docHref('draft-missing', { copied: '1' }) }
        : undefined;

  const signerItems: DetailItem[] = signers.map((s) => ({
    id: `signer-${s.order}`,
    title: `${s.order}. ${s.role}　${s.name}`,
    note: status === 'draft' ? '送簽後依這個順序簽署。' : s.signedOn ? `${s.signedOn} 簽署` : null,
    meta: status === 'draft' ? '還沒送簽' : status === 'voided' ? statusOf('voided').label : SIGN_STATUS[s.status],
    tone: status === 'voided' || status === 'draft' ? 'todo' : SIGN_TONE[s.status],
    ...(s.status === 'current' && status !== 'voided'
      ? {
          copy: { label: SIGN_LINK_TEXT.button(s.name), text: `prototype-sign-link-${s.order}`, result: SIGN_LINK_TEXT.copied(s.name) },
          action: { label: RESEND_TEXT.button, variant: 'secondary', dialog: { title: RESEND_TEXT.dialogTitle, description: RESEND_TEXT.dialogBody(s.name, s.email), confirm: RESEND_TEXT.confirm, cancel: RESEND_TEXT.cancel }, result: `${RESEND_TEXT.done(s.name, s.email)}。${PROTOTYPE_NOTE}` },
        }
      : {}),
  }));
  const signing = status === 'awaiting_tenant' || status === 'awaiting_landlord';
  const completed = status === 'completed';
  const signingSections: DetailSection[] = [
    { id: 'signers', title: '簽署人', count: status === 'draft' ? undefined : `${signers.filter((s) => s.status === 'signed').length}/${signers.length}`, block: { kind: 'items', items: signerItems } },
    {
      id: 'files',
      title: '檔案',
      block: {
        kind: 'items',
        items: [
          { id: 'preview', title: DOC_ACTION_LABELS.preview_pdf, meta: '原型沒有檔案', tone: 'todo' },
          ...(completed ? [{ id: 'signed', title: DOC_ACTION_LABELS.signed_pdf, meta: '原型沒有檔案', tone: 'done' as const }] : []),
          { id: 'record', title: DOC_ACTION_LABELS.audit_trail, note: completed ? '簽署已完成，簽署紀錄檔在合約詳情下載' : '簽署完成後才有簽署紀錄檔', meta: completed ? '原型沒有檔案' : '還沒有', tone: completed ? 'done' : 'todo' },
        ],
      },
    },
    ...(signing
      ? [
          {
            id: 'void',
            title: DOC_ACTION_LABELS.void,
            block: {
              kind: 'confirm' as const,
              lines: [VOID_DIALOG_WARNING],
              action: { label: DOC_ACTION_LABELS.void, variant: 'danger' as const, dialog: { title: `${DOC_ACTION_LABELS.void}${c.documentName}`, description: VOID_DIALOG_WARNING, confirm: '撤回合約', cancel: SEND_TEXT.cancel }, result: `已撤回「${c.documentName}」。${PROTOTYPE_NOTE}`, href: docHref('voided') },
            },
          },
        ]
      : []),
  ];

  const template = currentTemplate('lease');
  const derived: DetailItem[] =
    status === 'voided'
      ? [{ id: 'derived', title: `${c.documentName}（撤回後複製的新草稿）`, meta: statusOf('draft').label, tone: 'current', href: docHref('draft-missing', { copied: '1' }) }]
      : one(params.copied) === '1'
        ? [{ id: 'derived-from', title: `${c.documentName}（撤回後複製而來的原合約）`, meta: statusOf('voided').label, tone: 'done', href: docHref('voided') }]
        : [];
  const historySections: DetailSection[] = [
    { id: 'template', title: '範本', block: { kind: 'pairs', groups: [pairs('template', [['範本', template ? `${template.name}（第 ${template.version} 版）` : ''], ['法務審閱', unreviewedNotice(template) ?? '已審閱']])] } },
    { id: 'derived', title: '撤回後複製的關係', block: derived.length > 0 ? { kind: 'items', items: derived } : { kind: 'text', text: '這份合約沒有撤回後複製的新草稿，也不是從別的合約複製而來。' } },
    {
      id: 'history',
      title: '合約歷程',
      block: {
        kind: 'table',
        columns: [
          { key: 'on', label: '日期' },
          { key: 'time', label: '時間' },
          { key: 'label', label: '事件' },
          { key: 'actor', label: '行為者' },
          { key: 'note', label: '備註' },
        ],
        rows: eventsOf(status, long).map((e, i) => ({ id: `event-${i}`, cells: { on: e.on, time: e.time, label: contractEventTypeLabel(e.type), actor: contractEventActorLabel(e.actor, 'lease'), note: e.note ?? '' } })),
      },
    },
  ];

  const tabs = [
    { key: 'content', label: '契約內容', sections: contentSections(values, long, status) },
    { key: 'signing', label: '簽署狀態', sections: signingSections },
    { key: 'history', label: '版本與歷程', sections: historySections },
  ];
  const defaultTab = signing || status === 'declined' ? 'signing' : 'content';
  const tabParam = one(params.tab);
  const days = termDays(values.startDate, values.endDate);
  return {
    ...base,
    title: c.documentName,
    parent,
    detail: {
      status: { label: state.label, tone: state.tone },
      context: `${c.caseName}，${c.assetTitle}`,
      facts: [
        // 租期最長，佔兩欄才不換行；第二列是簽署方式與交付日
        { label: '租期', value: range(values.startDate, values.endDate) + (days !== null && days > 0 ? `（${days} 日）` : ''), wide: true },
        { label: '月租金', value: money(values.rent) },
        { label: '押金', value: money(values.deposit) },
        { label: SIGNING_METHOD_TEXT.title, value: methodLabel(method) },
        { label: REVIEW_DELIVERY_TEXT.deliveredOnLabel, value: values.deliveredOn ?? '' },
      ],
      action,
      lead,
      tabs: { label: '合約文件的頁籤', current: tabs.find((t) => t.key === tabParam)?.key ?? defaultTab, param: 'tab', items: tabs },
      initialResult: one(params.sent) === '1' ? `已送簽「${c.documentName}」，簽署通知已寄給${signers[0].role}。${PROTOTYPE_NOTE}` : one(params.copied) === '1' && status === 'draft' ? `已複製為新草稿。${PROTOTYPE_NOTE}` : undefined,
    },
  };
}
