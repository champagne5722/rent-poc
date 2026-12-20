import { signatureBoxBlockers } from '../contract-doc/signature-blockers';
import { missingFieldsForSendOf, partyOf } from '../contract-types';
import { partyLabels } from '../labels';
import { SIGNING_METHOD_TEXT } from '../labels/paper-signing-labels';
import type { MandateItem } from '../mandate-schedule';
import type { PdfPageMap } from '../pdf-layout';
import { reviewGate } from '../review-period';
import { evaluateRouting } from '../signature-routing';
import type { Contract } from '../types';
import type { AsideFact, AsideStep } from '../workspace-aside';
import { annexKindOfBlocker, blockerAnchor, getAt, REVIEW_ANCHOR, SIGNATURE_ANCHOR, stepIndexOfAnchor, type DraftSpec, type DraftStep } from './spec';

// 草稿續編的項目狀態（步驟引導）。純函式，沒有 I/O。
// 缺項仍是送簽 API 的同一組檢查（missingFieldsForSendOf、signatureBoxBlockers、reviewGate），這裡只把每個缺項歸到它所在的項目，
// 並算出右欄每一項的狀態。畫面（ContractDraftForm）不另外判斷缺不缺。

export interface DraftBlocker {
  text: string;
  /** missing 是要去填的；wait 是填完了、要等時間到（審閱期還沒滿）。 */
  kind: 'missing' | 'wait';
  /** 欄位、唯讀列或簽署區的錨點。 */
  anchor: string | null;
  /** 要到別頁處理時的連結（包租合約的附件）。 */
  href: string | null;
  /** 所在的項目。沒有對應欄位的缺項歸到最後一項。 */
  step: number;
}

export interface DraftBlockersInput {
  /** 畫面上目前的合約：欄位、交付日、簽名框與簽署方式都是最新的值。 */
  contract: Contract;
  items: readonly MandateItem[] | null;
  spec: DraftSpec;
  steps: readonly DraftStep[];
  /** PDF 的頁面地圖。簽署區讀完 PDF 才有。 */
  pages: Pick<PdfPageMap, 'statusAnnexPage'> | null;
  now: Date;
}

/** 送簽前還差的項目，每一筆帶所在的項目。草稿以外的狀態沒有缺項。 */
export function draftBlockers({ contract, items, spec, steps, pages, now }: DraftBlockersInput): DraftBlocker[] {
  if (contract.status !== 'draft') return [];
  const last = steps.length - 1;
  const stepOf = (anchor: string | null) => {
    const index = anchor ? stepIndexOfAnchor(steps, spec, anchor) : -1;
    return index < 0 ? last : index;
  };
  const annexStep = steps.findIndex((step) => step.kind === 'annex');
  let labels: string[] = [];
  try {
    labels = missingFieldsForSendOf(contract, items ? { mandateItems: [...items] } : undefined);
  } catch {
    // 欄位形狀壞掉時算不出缺項，由送簽 API 擋下
    labels = [];
  }
  const out: DraftBlocker[] = labels.map((label) => {
    const text = `${label}還沒填`;
    const annex = contract.contract_type === 'master_lease' ? annexKindOfBlocker(label) : null;
    if (annex) return { text, kind: 'missing', anchor: null, href: `/contracts/${encodeURIComponent(contract.id)}/attachments/${annex}`, step: annexStep < 0 ? last : annexStep };
    let anchor: string | null = null;
    try {
      anchor = blockerAnchor(contract, items, text);
    } catch {
      // 算不出錨點時缺項照列，歸到最後一項
    }
    return { text, kind: 'missing', anchor, href: null, step: stepOf(anchor) };
  });
  const routing = evaluateRouting((contract.fields as { routing?: unknown }).routing, contract.contract_type);
  if (!routing.ok) out.push({ text: routing.reason, kind: 'missing', anchor: SIGNATURE_ANCHOR, href: null, step: stepOf(SIGNATURE_ANCHOR) });
  for (const text of signatureBoxBlockers(contract, pages)) out.push({ text, kind: 'missing', anchor: SIGNATURE_ANCHOR, href: null, step: stepOf(SIGNATURE_ANCHOR) });
  // 審閱期：紙本不受閘門管，包租合約能記錄但不擋（和送簽 API 同一個函式）
  if (contract.signing_method !== 'paper') {
    const gate = reviewGate({ contractType: contract.contract_type, deliveredOn: contract.review_delivered_on, now });
    if (!gate.ok) {
      out.push(
        contract.review_delivered_on
          ? { text: gate.message, kind: 'wait', anchor: REVIEW_ANCHOR, href: null, step: stepOf(REVIEW_ANCHOR) }
          : { text: '還沒記錄交付契約全文的日期', kind: 'missing', anchor: REVIEW_ANCHOR, href: null, step: stepOf(REVIEW_ANCHOR) },
      );
    }
  }
  return out;
}

/** 還要去填的項目數（不含等時間到的）。 */
export const missingCount = (blockers: readonly DraftBlocker[]): number => blockers.filter((b) => b.kind === 'missing').length;

const hasValue = (value: unknown): boolean => {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
};

export const STEP_NOTE = {
  filled: '已填',
  carried: '已帶入',
  optional: '選填',
  boxesDone: '已放簽名框',
  locked: '補齊後才能送簽',
  ready: '可以送簽',
  missing: (n: number) => `缺 ${n} 項`,
  wait: '審閱期還沒滿',
} as const;

/**
 * 右欄每一項的狀態，形狀沿用工作區屬性欄的 AsideStep：done 是做完了，error 是有缺項，todo 是選填、要等或還不能做。
 * 目前在哪一項由畫面另外標示（aria-current），不佔用狀態：目前這一項自己也有缺不缺。
 * 草稿以外的狀態只能看，不列狀態文字。
 */
export function draftStepRows(input: { contract: Contract; spec: DraftSpec; steps: readonly DraftStep[]; blockers: readonly DraftBlocker[] }): AsideStep[] {
  const { contract, spec, steps, blockers } = input;
  const fields = contract.fields as unknown as Record<string, unknown>;
  const readOnly = contract.status !== 'draft';
  return steps.map((step, index): AsideStep => {
    const base = { key: step.key, title: step.title };
    if (readOnly) return { ...base, state: 'todo', note: '' };
    const own = blockers.filter((b) => b.step === index);
    const missing = own.filter((b) => b.kind === 'missing').length;
    if (step.kind === 'confirm') return blockers.length > 0 ? { ...base, state: 'todo', note: STEP_NOTE.locked } : { ...base, state: 'done', note: STEP_NOTE.ready };
    if (missing > 0) return { ...base, state: 'error', note: STEP_NOTE.missing(missing) };
    if (own.length > 0) return { ...base, state: 'todo', note: STEP_NOTE.wait };
    if (step.kind === 'readout') return { ...base, state: 'done', note: STEP_NOTE.carried };
    if (step.kind === 'signature') return { ...base, state: 'done', note: contract.signing_method === 'paper' ? SIGNING_METHOD_TEXT.paper : STEP_NOTE.boxesDone };
    if (step.kind === 'annex') return { ...base, state: 'done', note: STEP_NOTE.filled };
    const visible = spec.sections.filter((s) => step.sectionIds.includes(s.id)).flatMap((s) => s.fields.filter((f) => f.visible?.(fields) ?? true));
    // 交付日不在 fields 裡（review_delivered_on），另外看
    const value = (path: readonly string[]) => (path[0] === '__review_delivered_on' ? contract.review_delivered_on : getAt(fields, path));
    const anyFilled = visible.some((f) => hasValue(value(f.path)));
    const allOptional = visible.every((f) => f.optional || f.id === REVIEW_ANCHOR);
    return allOptional && !anyFilled ? { ...base, state: 'todo', note: STEP_NOTE.optional } : { ...base, state: 'done', note: STEP_NOTE.filled };
  });
}

const money = (value: number) => `NT$ ${value.toLocaleString('zh-TW')}`;

/** 右欄的合約摘要：文件名、雙方、標的、期間、租金與簽署方式。沒有值的不列。都是唯讀的既有資料。 */
export function draftFacts(contract: Contract, documentName: string, items: readonly MandateItem[] | null): AsideFact[] {
  const type = contract.contract_type;
  const fields = contract.fields as unknown as Record<string, unknown>;
  const text = (path: string[]) => {
    const value = getAt(fields, path);
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  };
  const num = (path: string[]) => {
    const value = getAt(fields, path);
    return typeof value === 'number' ? value : null;
  };
  const labels = partyLabels(type);
  const facts: AsideFact[] = [{ label: '合約', value: documentName }];
  let a = '';
  let b = '';
  try {
    a = partyOf(contract, 'party_a').name.trim();
    b = partyOf(contract, 'party_b').name.trim();
  } catch {
    // 欄位形狀壞掉時不列當事人
  }
  if (a) facts.push({ label: labels.partyA, value: a });
  if (b) facts.push({ label: labels.partyB, value: b });
  const leaseFamily = type === 'lease' || type === 'master_lease' || type === 'sublease';
  if (leaseFamily) {
    const property = text(['propertyName']) ?? text(['propertyAddress']);
    if (property) facts.push({ label: '物件', value: property });
  } else if (type === 'management') {
    if (items && items.length > 0) facts.push({ label: '租賃單位', value: items.map((i) => i.propertyName).join('、') });
  } else {
    const address = text(['property', 'address']);
    if (address) facts.push({ label: '物件', value: address });
  }
  const [start, end] = leaseFamily ? [text(['startDate']), text(['endDate'])] : [text(['termStart']), text(['termEnd'])];
  if (start && end) facts.push({ label: leaseFamily ? '租期' : '委託期間', value: `${start} 至 ${end}` });
  const rent = type === 'management' ? null : num(['rent']);
  if (rent !== null) facts.push({ label: '月租金', value: money(rent) });
  facts.push({ label: SIGNING_METHOD_TEXT.title, value: contract.signing_method === 'paper' ? SIGNING_METHOD_TEXT.paper : SIGNING_METHOD_TEXT.online });
  return facts;
}

/** 上次停在哪裡：項目的 key，加上最後聚焦的欄位（沒有是 null）。存在瀏覽器本機。 */
export interface DraftPosition {
  step: string;
  field: string | null;
}

/** 讀出本機存的位置。舊版只存欄位的 id（字串），照樣認得。 */
export function parsePosition(raw: string | null): DraftPosition | null {
  if (!raw) return null;
  if (raw.startsWith('f-')) return { step: '', field: raw };
  try {
    const value = JSON.parse(raw) as Partial<DraftPosition> | null;
    if (!value || typeof value.step !== 'string') return null;
    return { step: value.step, field: typeof value.field === 'string' ? value.field : null };
  } catch {
    return null;
  }
}

export interface DraftLanding {
  index: number;
  /** 要捲到的欄位或區塊。 */
  anchor: string | null;
  /** 從缺項連結進來時聚焦那個欄位，並把這一項的缺項標出來。回到上次的位置時只捲過去。 */
  focus: boolean;
}

/**
 * 打開草稿時要開到哪一項：網址有錨點（文件頁「繼續編輯」的缺項連結）以錨點為準，沒有就回到上次的位置，都沒有是第一項。
 */
export function resolveLanding(steps: readonly DraftStep[], spec: DraftSpec, hash: string, stored: DraftPosition | null): DraftLanding {
  if (hash) {
    const index = stepIndexOfAnchor(steps, spec, hash);
    if (index >= 0) return { index, anchor: hash, focus: true };
  }
  if (stored) {
    const byField = stored.field ? stepIndexOfAnchor(steps, spec, stored.field) : -1;
    if (byField >= 0) return { index: byField, anchor: stored.field, focus: false };
    const byStep = steps.findIndex((step) => step.key === stored.step);
    if (byStep >= 0) return { index: byStep, anchor: null, focus: false };
  }
  return { index: 0, anchor: null, focus: false };
}
