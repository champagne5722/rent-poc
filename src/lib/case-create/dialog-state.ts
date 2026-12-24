import type { FormDialogView, FormNotice } from '@/components/reui/templates/FormDialogTemplate';
import type { FormGroupDef, FormValues } from '@/components/reui/templates/form-fields';
import { isRequestSourcedKind, type CreationBlockedNext, type NewCaseKind } from '../property-case-entry';
import { businessOptions, chooseSource, creationPermissionNotice, mandateSources, masterLeaseSources, sourceKeyOf, type BusinessContext, type BusinessOption, type MandateSource, type RequestLite } from './businesses';
import type { AssetChoice } from './submit';

// 新增案件對話框的組合規則（#1392）：可選哪些業務、哪些資產、帶哪一份來源申請、何時能送出、送出什麼，只有這一份。
// 三個地方都用它：案件列表的對話框（components/case-create/CaseCreateFormDialog.tsx，官方元件）、
// 資產列表與資產詳情的對話框（components/case-create/CreateCaseDialog.tsx，外觀等資產頁那一批再換），以及展示站的原型（lib/design-system/prototype-case-create.ts）。
// 個別的規則仍在純函式（businesses.ts、submit.ts）；這裡照固定的順序把它們組起來，沒有 I/O。資料從哪裡讀由呼叫端決定（正式頁打 API，原型用假資料）。

export const NEW_CASE_TITLE = '新增案件';
export const NEW_CASE_DESCRIPTION = '建立後進入合約草稿，在草稿填寫內容。';
/** 同一個動作在所有入口、對話框與按鈕的字樣：「新增」加案件種類名稱，例如「新增租賃案件」。 */
export const newCaseLabel = (kindLabel: string) => `新增${kindLabel}`;
/** 由申請帶入、使用者不能改的說明（委託管理與委託租賃）。 */
export const FROM_REQUEST_NOTE = '委託人、受託人與標的由申請帶入，在草稿不能修改。';
/** 還沒選資產就送出時，資產欄位的錯誤（句型比照登錄物件頁的「請選縣市」）。 */
export const ASSET_REQUIRED = '請選資產';
/** 讀取這件資產的資料失敗時的重試鈕，和資產頁的對話框（CreateCaseForm.tsx）同一個字。 */
export const RETRY_LABEL = '重新讀取';

/** 這件資產在伺服端看到的事（GET /api/properties/[id]）。 */
export interface AssetCaseFacts {
  id: string;
  availableKinds: readonly string[];
  hostRole?: 'owner' | 'practice' | null;
  caseBlocks?: BusinessContext['caseBlocks'];
  /** 讀取失敗。 */
  failed?: boolean;
}

export interface CreateCaseData {
  /** 資產已知（從資產列表或詳情進來）。沒帶時讓使用者從自己的資產選。 */
  fixedAsset?: { id: string; title: string };
  /** 可以選的資產；null 是讀取中。 */
  choices: readonly AssetChoice[] | null;
  /** 讀不到資產清單時的原因（只在要選資產時寫出）。 */
  choicesError?: string | null;
  /** 已接受的申請；null 是讀取中。 */
  requests: readonly RequestLite[] | null;
  /** 申請清單讀取失敗：委託管理與委託租賃不能說「沒有申請」，要說讀不到。 */
  requestsFailed?: boolean;
  /** 目前資產在伺服端看到的事；還沒讀到或讀的是別件資產時不算。 */
  assetFacts: AssetCaseFacts | null;
  /** 唯讀成員是 false。沒給時當作可以，送出時伺服端仍會檢查。 */
  canCreate?: boolean;
  /** 入口帶來的申請編號（申請詳情的擬約連結）。 */
  initialRequestId?: string;
  /** 已經有進行中的同種案件的租賃單位編號：預設帶入的來源跳過這些單位（#1249）。 */
  occupiedUnitIds?: { management?: readonly string[]; letting_mandate?: readonly string[] };
}

/** 使用者在對話框選的值。 */
export interface CreateCaseValues {
  asset: string;
  kind: string;
  source: string;
}

export interface CreateCaseSourceView {
  key: string;
  label: string;
  unitCount: number;
  unitName?: string;
}

/** 送出前就寫出的原因。pending 是讀取中，不是錯誤；retry 是可以重新讀取這件資產的資料。 */
export interface CreateCaseNotice {
  message: string;
  next?: CreationBlockedNext;
  pending?: boolean;
  retry?: boolean;
}

export type NewCaseBody = { propertyId?: string; kind: NewCaseKind; requestId?: string; rentalUnitId?: string };

const dateOf = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);
const MANDATE_KINDS: ReadonlySet<NewCaseKind> = new Set(['management', 'letting_mandate']);

/** 欄位下方的補充說明。 */
export function createCaseNote(kind: NewCaseKind, source: Pick<CreateCaseSourceView, 'unitCount' | 'unitName'> | undefined): string | undefined {
  if (kind === 'master_lease' && source) return `包租案件涵蓋申請在這件資產的 ${source.unitCount} 個租賃單位。`;
  if (kind === 'management' && source) return `委託管理案件涵蓋申請在這件資產的 ${source.unitCount} 個租賃單位。${FROM_REQUEST_NOTE}`;
  if (kind === 'letting_mandate' && source) return `委託租賃案件針對租賃單位「${source.unitName ?? '這個單位'}」。${FROM_REQUEST_NOTE}`;
  if (kind === 'sublease') return '包租案件的租期會帶入轉租合約，在草稿不能修改。';
  return undefined;
}

/** 對話框目前的狀態：選項、帶入的來源、送出前的原因、能不能送出、送出什麼。 */
export function createCaseState(data: CreateCaseData, values: CreateCaseValues) {
  const targetId = data.fixedAsset?.id ?? values.asset;
  const target = data.choices?.find((c) => c.id === targetId) ?? null;
  const unitIds = targetId ? (target?.unitIds ?? [targetId]) : null;
  const facts = data.assetFacts && data.assetFacts.id === targetId ? data.assetFacts : null;
  const kindsFailed = facts?.failed === true;
  const availableKinds = facts && !facts.failed ? facts.availableKinds : null;
  const ready = data.choices !== null && data.requests !== null;
  const requests = data.requests ?? [];
  const options: BusinessOption[] = ready
    ? businessOptions({ requests, assetId: targetId || null, unitIds, availableKinds, hostRole: facts?.hostRole ?? null, caseBlocks: facts?.caseBlocks ?? null })
    : businessOptions({ requests: [], assetId: null, unitIds: null, availableKinds: null }).slice(0, 1);
  const option = options.find((o) => o.kind === values.kind) ?? options[0]!;
  const kind = option.kind;

  const sources: MandateSource[] = !unitIds ? [] : kind === 'master_lease' ? masterLeaseSources(requests, unitIds) : MANDATE_KINDS.has(kind) ? mandateSources(kind as 'management' | 'letting_mandate', requests, unitIds) : [];
  const occupied = new Set(MANDATE_KINDS.has(kind) ? (data.occupiedUnitIds?.[kind as 'management' | 'letting_mandate'] ?? []) : []);
  const source = chooseSource(sources, values.source, data.initialRequestId, occupied);
  const sourceViews: CreateCaseSourceView[] = sources.map((s) => {
    const date = `${dateOf(requests.find((r) => r.id === s.requestId)?.accepted_at) ?? '已'} 接受`;
    return { key: sourceKeyOf(s), unitCount: s.unitCount, ...(s.unitName ? { unitName: s.unitName } : {}), label: s.unitName ? `${date}・${s.unitName}` : date };
  });
  const sourceKey = source ? sourceKeyOf(source) : '';
  const sourceView = sourceViews.find((x) => x.key === sourceKey);

  // 要選資產時，包租只列有已接受申請涵蓋的資產
  const visibleChoices = data.choices && kind === 'master_lease' ? data.choices.filter((c) => masterLeaseSources(requests, c.unitIds).length > 0) : data.choices;

  // 建立前就知道會被擋下的原因：沒有權限、讀不到申請、這種業務建不成；要選資產時，未核對的資產
  const known = kind === 'lease' || kind === 'master_lease' ? (!data.fixedAsset ? (target?.blocked ?? null) : null) : null;
  const mandateLoadFailed = data.requestsFailed === true && MANDATE_KINDS.has(kind);
  const preBlocked: CreateCaseNotice | null = creationPermissionNotice(data.canCreate) ?? (mandateLoadFailed ? { message: '載入申請失敗，請關閉後再試一次。' } : (option.blocked ?? known));
  // 讀取中與讀取失敗都在送出前寫出來，不讓使用者看到別的原因（例如沒有生效的包租案件）
  const waitingForKinds = !!targetId && availableKinds === null && !kindsFailed;
  const kindsNotice: CreateCaseNotice | null = kindsFailed ? { message: '讀取這件資產的資料失敗。', retry: true } : waitingForKinds ? { message: '正在讀取這件資產的資料。', pending: true } : null;
  const loadNotice: CreateCaseNotice | null = data.choicesError && !data.fixedAsset ? { message: data.choicesError } : kindsNotice;
  const needsSource = isRequestSourcedKind(kind) && source === null;
  /** 不看有沒有選資產：還沒選資產時送出鈕仍可按，按下後資產欄位顯示錯誤（frontend-guidance F10）。 */
  const blocked = !ready || preBlocked !== null || loadNotice !== null || needsSource;

  // 委託管理與委託租賃不綁單一物件：只送申請（與租賃單位），當事人與標的由伺服端依申請帶入
  const body: NewCaseBody | null =
    targetId && !blocked
      ? MANDATE_KINDS.has(kind)
        ? { kind, requestId: source?.requestId, rentalUnitId: source?.rentalUnitId }
        : { propertyId: kind === 'master_lease' && source ? source.propertyId : targetId, kind, requestId: source?.requestId }
      : null;

  return {
    targetId,
    target,
    ready,
    options,
    option,
    kind,
    sources: sourceViews,
    sourceKey,
    sourceView,
    visibleChoices,
    preBlocked,
    loadNotice,
    /** 送出前要寫出的原因：讀取的狀況優先，其次是建不成的原因。 */
    notice: loadNotice ?? preBlocked,
    waitingForKinds,
    kindsFailed,
    needsSource,
    blocked,
    note: createCaseNote(kind, sourceView ?? sourceViews[0]),
    body,
    values: { asset: targetId, kind, source: sourceKey } satisfies CreateCaseValues,
  };
}

export type CreateCaseState = ReturnType<typeof createCaseState>;

/**
 * 官方元件的對話框（FormDialogTemplate）要的樣子：欄位、說明、原因、送出鈕。案件列表與原型用同一份，資產由使用者選（不給 fixedAsset）。
 * linkOf 換掉去處的網址（原型把正式頁的網址換成原型裡的位置）。
 */
export function createCaseFormView(
  data: CreateCaseData,
  raw: FormValues,
  /** canRetry：入口有重試鈕（案件列表）。原型沒有，讀取失敗時照舊請使用者關閉後再試。 */
  ctx: { pending: boolean; notice: FormNotice | null; canRetry?: boolean },
  linkOf: (href: string) => string = (href) => href,
): FormDialogView & { body: NewCaseBody | null; state: CreateCaseState } {
  const state = createCaseState(data, { asset: raw.asset ?? '', kind: raw.kind ?? '', source: raw.source ?? '' });
  const fromRequest = state.kind === 'master_lease' || MANDATE_KINDS.has(state.kind);
  const assetEmpty = data.choices === null ? '載入資產中' : '目前沒有可以建立案件的資產。';
  const groups: FormGroupDef[] = [
    {
      id: 'case',
      rows: [
        [
          {
            kind: 'select',
            name: 'asset',
            label: '資產',
            required: ASSET_REQUIRED,
            placeholder: '選擇資產',
            emptyText: assetEmpty,
            options: (state.visibleChoices ?? []).map((c) => ({ value: c.id, label: c.blocked ? `${c.title}（尚未核對）` : c.title })),
          },
        ],
        [{ kind: 'select', name: 'kind', label: '業務', options: state.options.map((o) => ({ value: o.kind, label: o.label })), disabled: state.options.length < 2 }],
        [{ kind: 'select', name: 'source', label: '來源申請', options: state.sources.map((x) => ({ value: x.key, label: x.label })), hidden: !(fromRequest && state.sources.length > 1) }],
      ],
    },
  ];
  const shown = state.notice;
  const notice: FormNotice | null =
    ctx.notice ??
    (shown
      ? {
          message: shown.retry && !ctx.canRetry ? `${shown.message}請關閉後再試一次。` : shown.message,
          ...(shown.retry && ctx.canRetry ? { retryLabel: RETRY_LABEL } : {}),
          ...(shown.pending ? { pending: true } : {}),
          ...(shown.next ? { link: { label: shown.next.label, href: linkOf(shown.next.href) } } : {}),
        }
      : null);
  return {
    title: NEW_CASE_TITLE,
    description: NEW_CASE_DESCRIPTION,
    groups,
    values: state.values,
    note: state.note,
    notice,
    submitLabel: ctx.pending ? '新增中' : newCaseLabel(state.option.label),
    canSubmit: !ctx.pending && !state.blocked,
    body: state.body,
    state,
  };
}
