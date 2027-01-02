import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CoOwnerConsentReviewPanel, { confirmText, reviewFields } from '@/components/CoOwnerConsentReviewPanel';
import DeskQueue from '@/components/DeskQueue';
import DesignSystemOverview from '@/components/design-system-settings/DesignSystemOverview';
import CasesPrototype from '@/components/design-system-settings/CasesPrototype';
import { ENTRY_SITUATIONS } from '@/lib/design-system/prototype-asset/entry-form';
import { OWNER_NAME } from '@/lib/design-system/prototype-asset/seeds';
import AssetHomePrototype from '@/components/design-system-settings/AssetHomePrototype';
import AssetMoneyPrototype from '@/components/design-system-settings/AssetMoneyPrototype';
import AssetEntryPrototype from '@/components/design-system-settings/AssetEntryPrototype';
import AssetDocsPrototype from '@/components/design-system-settings/AssetDocsPrototype';
import AssetMattersPrototype from '@/components/design-system-settings/AssetMattersPrototype';
import AssetSalePrototype from '@/components/design-system-settings/AssetSalePrototype';
import OwnerViewPrototype from '@/components/design-system-settings/OwnerViewPrototype';
import PaperConfirmPrototype from '@/components/design-system-settings/PaperConfirmPrototype';
import SignatureEditorPrototype from '@/components/design-system-settings/SignatureEditorPrototype';
import SecondAdminPrototype from '@/components/design-system-settings/SecondAdminPrototype';
import PendingPrototype from '@/components/design-system-settings/PendingPrototype';
import PropertiesPrototype from '@/components/design-system-settings/PropertiesPrototype';
import ShellComposition from '@/components/design-system-settings/ShellComposition';
import ListComposition from '@/components/design-system-settings/ListComposition';
import DesignSystemSettings from '@/components/design-system-settings/DesignSystemSettings';
import OfficialConfirmScreen from '@/components/paper-confirm/OfficialConfirmScreen';
import { apiData as proxyApiData, contactApiData as proxyContactApiData, PRACTICE as PROXY_PRACTICE } from '@/components/proxy-confirm/fixtures';
import { parseContactView as parseProxyContactView, parseView as parseProxyView } from '@/components/proxy-confirm/api';
import ProxyConfirmScreen from '@/components/proxy-confirm/ProxyConfirmScreen';
import OwnerLinkPage from '@/components/mandate-requests/official/OwnerLinkPage';
import OwnerRequestScreen from '@/components/mandate-requests/official/OwnerRequestScreen';
import {
  consentNoticeFixture,
  DRAFT_NOTICE_TEXT,
  draftFixture,
  FIXTURE_USER_DATA,
  linkViewFixture,
  optionsFixture,
  principalNoticeFixture,
  PRINCIPAL_NOTICE_TEXT,
  requestFixture,
} from '@/components/mandate-requests/official/fixtures';
import { decisionErrorText, OWNER_END_CONFIRM_TEXT } from '@/lib/mandate-requests/view';
import { TrustFields } from '@/components/mandate-requests/official/TranscriptPanel';
import { ENDED_TEXT, SUBMITTED_TEXT, TRANSCRIPT_OUTCOME_TEXT, WITHDRAWN_TEXT } from '@/lib/mandate-requests/owner-flow-texts';
import { CLAIM_EXPIRED_TEXT, CLAIM_FAILED_TEXT, CLAIM_NETWORK_TEXT, END_FAILED_TEXT, NETWORK_RETRY_TEXT, WITHDRAW_FAILED_TEXT } from '@/lib/mandate-requests/owner-flow-client';
import { TRUST_FIELD_MAX } from '@/lib/ownership/forms';
import { trustCountText } from '@/lib/ownership/transcript-texts';
import { acquiredAtError, claimedOwnerError, interpretConsentResponse, interpretTranscriptResponse, transcriptFileError, trustFieldError } from '@/lib/ownership/transcript-client';
import { noticeFailureText } from '@/lib/mandate-requests/principal-notice';
import { NOTICE_STALE_TEXT } from '@/lib/labels/consent-notice-labels';
import { contactIssues as proxyContactIssues } from '@/components/proxy-confirm/state';
import { emptyContact as proxyEmptyContact, type ScreenState as ProxyScreenState } from '@/components/proxy-confirm/screen-types';
import type { ScreenState as PaperScreenState } from '@/components/paper-confirm/screen-types';
import type { PageLoad } from '@/components/sublease-consent-link/api';
import ConsentLinkScreen from '@/components/sublease-consent-link/ConsentLinkScreen';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import InfoSkeleton from '@/components/reui/templates/InfoSkeleton';
import ListSkeleton from '@/components/reui/templates/ListSkeleton';
import ListTemplate from '@/components/reui/templates/ListTemplate';
import SingleTemplate from '@/components/reui/templates/SingleTemplate';
import { demoListComposition } from '@/lib/design-system/demo-list';
import { demoShellView } from '@/lib/design-system/demo-shell';
import { CREATE_CASE_ASSETS, CREATE_CASE_SITUATIONS, createCaseStart, createCaseView } from '@/lib/design-system/prototype-case-create';
import { NEW_CASE_ID, PROTOTYPE_SITUATIONS } from '@/lib/design-system/prototype-cases';
import { PROPERTY_TYPES } from '@/lib/types';
import { FILLED_VALUES, PROPERTY_NEW_SITUATIONS } from '@/lib/design-system/prototype-property-new';
import { CASE_DETAIL_SITUATIONS, STATE_SAMPLES, caseDetailPrototype } from '@/lib/design-system/prototype-case-detail';
import { SIGNATURE_EDITOR_SITUATIONS } from '@/lib/design-system/prototype-signature-editor';
import { REMINDER, SECOND_ADMIN_DATA_STATES, SECOND_ADMIN_SITUATIONS, secondAdminParams, secondAdminView } from '@/lib/design-system/prototype-second-admin';
import { PAPER_CONFIRM_SITUATIONS, PAPER_CONFIRM_USER_DATA, paperConfirmDemoView, PAPER_CONFIRM_INVALID_MESSAGE } from '@/lib/design-system/prototype-paper-confirm';
import { CONFIRM_BUTTON_LABEL, CONFIRM_TEXT, DECLINE_BUTTON_LABEL, DONE_TITLES, gateHint, reasonLabel, reviewPrompt } from '@/lib/paper-signing/screen-texts';
import { FRAME_TEXT } from '@/lib/public-confirm/frame-texts';
import { PAPER_NOTICE_STALE_MESSAGE, PAPER_PROCESSING_FAILED_MESSAGE } from '@/lib/paper-signing/texts';
import { ASSET_SITUATIONS, ASSET_STARTS, assetParams } from '@/lib/design-system/prototype-asset/pages';
import { OWNER_VIEW_PHASES, OWNER_VIEW_SITUATIONS, OWNER_VIEW_WAYS, ownerViewHref, ownerViewParams, ownerViewPrototype, type OwnerViewParams } from '@/lib/design-system/prototype-owner-view';
import type { DetailConfirm } from '@/components/reui/templates/DashboardDetailTemplate';
import { DEMO_STATES } from '@/lib/design-system/demo-state';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars } from '@/lib/design-system/theme-source';
import { designSystemView, type DesignSystemViewInput, type DesignSystemViewState } from '@/lib/design-system/view';
import { DECISION_DONE_TEXT, endDoneText, postDecision, postEnd, recheckText, validateEndFormValues, validateReviewForm, type ReviewFormValues } from '@/lib/co-owner-consent/desk-view';
import { visibleCopyOf } from './check';
import { CHECK_FAILED_MESSAGES, END_REASONS, RECHECK_MESSAGES, REJECT_REASONS } from '@/lib/co-owner-consent/review';
import { NAV_LABEL } from '@/lib/nav/labels';
import { PROXY_LINK_INVALID_MESSAGE } from '@/lib/proxy-requests/texts';
import { DELIVERY_LINK_INVALID_MESSAGE } from '@/lib/sublease-consent-delivery/texts';
import type { CoOwnerPreview, CoOwnerReviewHeader } from '@/lib/ownership/co-owner-desk';
import type { CoOwnerConsentKind } from '@/lib/types';
import type { QueueItem } from '@/lib/practice-entities/desk';
import { ROUTE_REGISTRY } from '../ui-structure/route-registry.mjs';

// 受文字檢查的頁面。只給測試用。
// 清單不在這裡：已遷移的路由（status 是 migrated）取自路由登記表（src/lib/ui-structure/route-registry.mjs），不另立清單。
// 路由登記成 migrated 之後，在 RENDERERS 加一筆它的畫面；沒加的話 registry.guard.test.ts 失敗。
//   RENDERERS      路由對到它的各種畫面：用示範資料，加上把每一種寫法都走到的資料。畫面上的每一段字都要在 terms.json 有登記
//   COPY_SOURCES   頁面檔與範本以外，產生這一頁文字的原始檔（例如 display.ts）。禁用詞的檢查會掃它們
//   userData       畫面裡使用者自己的資料（名稱、地址），不算畫面的用詞，不比對登記表
//   extra          靜態畫面看不到、但使用者會讀到的字（確認視窗、送出後的結果與錯誤訊息）。照畫面上的字一樣檢查
//   derivedFrom    展示站的字寫在資料檔（catalog.ts 等）。畫面上的字對得到這些檔裡寫的字，就算有來源，不逐句抄進 terms.json（一個事實只放一處）。
//                  禁用詞的檢查照樣套用在每一段字上。真實頁面（審核台等）沒有這一項（空陣列），每一段字都必須登記
//   files          頁面檔、主元件、COPY_SOURCES，加上頁面檔同目錄的 error.tsx、not-found.tsx、loading.tsx（自動納入，不手寫）

export interface CopyRender {
  name: string;
  html: string;
  userData: readonly string[];
  extra?: readonly string[];
}

export interface CopyPage {
  route: string;
  /** 要掃原始碼的檔：頁面檔、主元件、產生文字的檔。 */
  files: string[];
  /** 畫面上的字有來源的資料檔（字寫在那裡的，不必登記）。沒有是空陣列。 */
  derivedFrom: string[];
  renders: () => CopyRender[] | Promise<CopyRender[]>;
}

/** 頁面範本與組合元件所在的目錄。每個已遷移的頁面都用，所以每一頁的禁用詞檢查都掃（G4 的範圍，eslint.config.mjs 的 designSystemScope）。 */
export const DESIGN_SYSTEM_DIRS = ['src/components/reui/templates', 'src/components/reui/patterns'] as const;

/** 頁面檔同目錄的錯誤、找不到、載入中畫面。這三種檔放在頁面檔旁邊，Next.js 自己接上，登記表不會列它們，所以自動找。 */
export const STATE_FILE_NAMES = ['error.tsx', 'not-found.tsx', 'loading.tsx'] as const;

export function stateFilesOf(pageFile: string, exists: (path: string) => boolean = (p) => existsSync(join(process.cwd(), p))): string[] {
  return STATE_FILE_NAMES.map((name) => join(dirname(pageFile), name).split('\\').join('/')).filter(exists);
}

/** 登記表裡已遷移的路由。 */
export const migratedRoutes = (): string[] => ROUTE_REGISTRY.filter((e) => e.status === 'migrated').map((e) => e.route);

const html = (element: ReactElement) => renderToStaticMarkup(element);

/** 列表版型一次只畫第一個檢視。把每個檢視輪流放到第一個，各畫一次，每個檢視的字都走到。 */
function eachViewFirst(element: ReactElement): { view: string; html: string }[] {
  const props = element.props as { views: { id: string; label: string }[] };
  return props.views.map((v) => ({ view: v.label, html: html(createElement(ListTemplate as never, { ...props, views: [v, ...props.views.filter((o) => o.id !== v.id)] })) }));
}

// 審核台（/desk）的示範資料。名稱、鍵與證號是使用者的資料，列在 DESK_USER_DATA。
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const deskItem = (over: Partial<QueueItem> & Pick<QueueItem, 'id' | 'type'>): QueueItem => ({
  subjectType: 'x',
  subjectId: 'x',
  status: 'open',
  createdAt: '2026-12-01T00:00:00Z',
  resolvedAt: null,
  resolution: null,
  waitingMs: 5 * HOUR,
  waitingBusinessMs: 5 * HOUR,
  overdue: false,
  summary: {},
  ...over,
});
const CLAIMED = { cityCode: 'A', townCode: '01', sectionCode: '0001', buildingNo: '00100', subNo: '000' };
const CLAIMED_NAMES = { cityName: '臺北市', townName: '大安區', sectionName: '某某段', sectionSubName: '一小段' };
const DESK_USER_DATA = ['甲租賃公司', '乙代管公司', '丙某某', '12345', 'permit-1', '臺北市 大安區 某某段 一小段　建號 00100-000'] as const;

const deskOpen: QueueItem[] = [
  deskItem({ id: 'o1', type: 'license', summary: { entityName: '甲租賃公司', taxId: '12345', kinds: ['management', 'master_lease', 'brokerage'], permitNo: 'permit-1' }, waitingMs: 20 * 60_000 }),
  deskItem({ id: 'o2', type: 'license', summary: { entityName: '甲租賃公司', kind: 'management' }, waitingMs: 10_000 }),
  deskItem({ id: 'o3', type: 'certificate', summary: { partyName: '丙某某', entityName: '乙代管公司', certificateKind: 'rental_housing_manager' }, waitingMs: 2 * DAY }),
  deskItem({ id: 'o4', type: 'employment', summary: { partyName: '丙某某', entityName: '乙代管公司', certificateKind: 'real_estate_broker' }, waitingMs: 4 * DAY }),
  deskItem({ id: 'o5', type: 'consent', summary: { partyName: '丙某某', entityName: '乙代管公司', certificateKind: 'real_estate_sales_agent' } }),
  deskItem({ id: 'o6', type: 'entity_recheck', summary: { entityName: '乙代管公司', taxId: '12345', kind: 'master_lease' } }),
  deskItem({ id: 'o7', type: 'employment_recheck', summary: { partyName: '丙某某', entityName: '乙代管公司', kind: 'brokerage' } }),
  deskItem({ id: 'o8', type: 'entity_claim', summary: { entityName: '乙代管公司', taxId: '12345' } }),
  deskItem({ id: 'o9', type: 'leasing_authority', summary: { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES }, waitingBusinessMs: 3 * HOUR }),
  deskItem({ id: 'o10', type: 'leasing_authority', overdue: true, summary: { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES }, waitingBusinessMs: 2 * DAY }),
  deskItem({ id: 'o11', type: 'leasing_authority', summary: { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES, held: true } }),
  deskItem({ id: 'o12', type: 'anchor_rekey', summary: { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES } }),
  deskItem({ id: 'o13', type: 'co_owner_consent', summary: { partyName: '丙某某' } }),
];
const resolved = (id: string, type: string, resolution: string, summary: QueueItem['summary']): QueueItem => deskItem({ id, type, status: 'resolved', resolution, resolvedAt: '2026-12-02T00:00:00Z', summary });
const deskResolved: QueueItem[] = [
  ...['match', 'mismatch', 'not_found', 'revoked', 'claim_to_claimant', 'claim_keep_registrant', 'superseded', 'withdrawn'].map((r, i) => resolved(`r${i}`, 'license', r, { entityName: '甲租賃公司', kind: 'management' })),
  resolved('ra', 'leasing_authority', 'match', { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES }),
  resolved('rb', 'leasing_authority', 'mismatch', { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES }),
  resolved('rc', 'leasing_authority', 'superseded', { claimantOrgName: '甲租賃公司', claimedKey: CLAIMED, claimedKeyNames: CLAIMED_NAMES }),
];

// ---- 共有人同意書核對（/desk/co-owner-consents/[id]） ----

const CONSENT_ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const CONSENT_HEADER: CoOwnerReviewHeader = { id: CONSENT_ID, status: 'open', resolution: null, consentId: 'c1', createdAt: '2026-12-01T02:00:00Z', resolvedAt: null, claimantOrgId: 'o1', claimantOrgName: '甲租賃公司' };
const CONSENT_ENTRIES = [
  { recordedRowNo: 1, currentRowNo: 1, holderMasked: '王○明', registrationSeq: '0001', share: { num: 1, den: 2 } },
  { recordedRowNo: 2, currentRowNo: null, holderMasked: '陳○玲', registrationSeq: null, share: null },
];
// ZZZZZZ 是項目編號的末碼（shortUlid），資料
const CONSENT_USER_DATA = ['甲租賃公司', '王○明', '陳○玲', '臺北市大安區某路 1 號', '0001', 'ZZZZZZ'] as const;
const consentPreview = (over: Partial<CoOwnerPreview> = {}): CoOwnerPreview => ({
  consentId: 'c1',
  contractId: 'k1',
  requestId: null,
  rentalUnitId: null,
  kind: 'consent_letter',
  seq: 1,
  uploadedAt: '2026-12-01T01:00:00Z',
  resolution: null,
  ended: false,
  rejectReason: null,
  endedReason: null,
  problem: null,
  address: '臺北市大安區某路 1 號',
  entries: CONSENT_ENTRIES,
  fileUrl: '/api/files/x',
  ...over,
});

/** 送出判定與記錄撤回時，伺服器回的每一種失敗，畫面顯示的固定訊息。 */
async function consentFailureTexts(): Promise<string[]> {
  const reply = (status: number, body: Record<string, unknown>): typeof fetch => async () => new Response(JSON.stringify(body), { status });
  const decisions: [number, Record<string, unknown>][] = [
    [400, { field: 'verdict', error: '請選擇通過或退回' }],
    [400, { field: 'scope_note', error: 'scope_note 必須是文字' }],
    [401, {}],
    [403, {}],
    [404, {}],
    [409, {}],
    [500, {}],
    ...Object.keys(CHECK_FAILED_MESSAGES).map((detail): [number, Record<string, unknown>] => [422, { code: 'checks_failed', detail }]),
    ...Object.keys(RECHECK_MESSAGES).map((problem): [number, Record<string, unknown>] => [422, { code: 'recheck_failed', problem }]),
    [422, { code: 'checks_failed' }],
    [422, { code: 'recheck_failed' }],
  ];
  const texts: string[] = [];
  for (const [status, body] of decisions) {
    const r = await postDecision(reply(status, body), 'x', {});
    if (r.kind === 'failure') texts.push(r.failure.message);
  }
  for (const [status, body] of [[409, { code: 'already_ended' }], [409, {}], [403, {}]] as [number, Record<string, unknown>][]) {
    const r = await postEnd(reply(status, body), 'x', { reason: 'lease_consent_withdrawn', requested_on: '2026-12-01' });
    if (r.kind === 'failure') texts.push(r.failure.message);
  }
  const offline = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  for (const r of [await postDecision(offline, 'x', {}), await postEnd(offline, 'x', { reason: 'lease_consent_withdrawn', requested_on: '2026-12-01' })]) if (r.kind === 'failure') texts.push(r.failure.message);
  return texts;
}

/** 表單檢查的每一種錯誤訊息。 */
function consentValidationTexts(): string[] {
  const out: string[] = [];
  const review = (kind: CoOwnerConsentKind, values: ReviewFormValues) => {
    const r = validateReviewForm(kind, values);
    if (!r.ok) out.push(r.error.message);
  };
  review('consent_letter', {});
  review('consent_letter', { verdict: 'reject' });
  review('consent_letter', { verdict: 'verify', checks: [] });
  review('consent_letter', { verdict: 'verify', checks: ['is_template', 'sign_lease', 'sign_pii', 'no_id_number'] });
  review('consent_letter', { verdict: 'verify', checks: ['is_template', 'sign_lease', 'sign_pii', 'no_id_number'], templateVersion: 'v1', periodStart: '2026-12-31', periodEnd: '2026-01-01' });
  review('consent_letter', { verdict: 'verify', checks: ['is_template', 'sign_lease', 'sign_pii', 'no_id_number'], templateVersion: 'v1', scopeNote: 'A123456789' });
  review('management_agreement', { verdict: 'verify', checks: ['grants_lease'] });
  for (const values of [{}, { endReason: 'lease_consent_withdrawn' }, { endReason: 'lease_consent_withdrawn', requestedOn: '2999-01-01' }, { endReason: 'lease_consent_withdrawn', requestedOn: '1999-01-01' }]) {
    const r = validateEndFormValues(values, '2026-12-21');
    if (!r.ok) out.push(r.error.message);
  }
  return out;
}

async function consentFailureRenders(): Promise<CopyRender[]> {
  return [{ name: '送出失敗的訊息', html: '', userData: [], extra: await consentFailureTexts() }];
}

function consentRenders(): CopyRender[] {
  const userData = [...CONSENT_USER_DATA];
  const panel = (name: string, preview: CoOwnerPreview, header = CONSENT_HEADER, extra: readonly string[] = []): CopyRender => ({
    name,
    html: html(createElement(CoOwnerConsentReviewPanel, { header, preview, today: '2026-12-21' })),
    userData,
    extra,
  });
  const done = (resolution: 'verified' | 'rejected' | 'withdrawn', over: Partial<CoOwnerPreview> = {}) => consentPreview({ resolution, ...over });
  const resolvedHeader: CoOwnerReviewHeader = { ...CONSENT_HEADER, status: 'resolved', resolvedAt: '2026-12-02T02:00:00Z' };
  const templateFields = reviewFields('consent_letter', { verdict: 'verify', checks: [] }, {}, false, () => undefined);
  const agreementFields = reviewFields('management_agreement', { verdict: 'verify', checks: [] }, {}, false, () => undefined);
  const rejectFields = reviewFields('consent_letter', { verdict: 'reject' }, {}, true, () => undefined);
  const fieldTexts = (fields: ReturnType<typeof reviewFields>): string[] =>
    fields.flatMap((f) => [f.label, ...('hint' in f && f.hint ? [f.hint] : []), ...('placeholder' in f && f.placeholder ? [f.placeholder] : []), ...('options' in f ? f.options.map((o) => o.label) : [])]);
  const confirms = [
    confirmText({ form: 'review', body: {}, verdict: 'verify', rejectReason: null }),
    confirmText({ form: 'review', body: {}, verdict: 'reject', rejectReason: 'unreadable' }),
    confirmText({ form: 'end', body: { reason: 'lease_consent_withdrawn', requested_on: '2026-12-01' } }),
  ].flatMap((c) => [c.title, c.body, c.okText]);
  const results = [DECISION_DONE_TEXT.verified, DECISION_DONE_TEXT.rejected, endDoneText(true), endDoneText(false), '返回修改'];
  return [
    panel('待核對（同意書）', consentPreview(), CONSENT_HEADER, [...confirms, ...results, ...fieldTexts(templateFields), ...fieldTexts(agreementFields), ...fieldTexts(rejectFields), ...consentValidationTexts()]),
    panel('待核對（管理約定）', consentPreview({ kind: 'management_agreement' })),
    panel('待核對（申請加租賃單位的同意書）', consentPreview({ contractId: null, requestId: 'r1', rentalUnitId: 'u1' })),
    ...Object.keys(RECHECK_MESSAGES).map((problem) => panel(`待核對（重驗不過：${problem}）`, consentPreview({ problem }), CONSENT_HEADER, [recheckText(problem)])),
    panel('待核對（沒有所有權人資料）', consentPreview({ entries: [], address: null }), { ...CONSENT_HEADER, claimantOrgName: null }),
    panel('已通過', done('verified'), resolvedHeader),
    panel('已通過後失效', done('verified', { ended: true, endedReason: 'lease_consent_withdrawn' }), resolvedHeader),
    ...REJECT_REASONS.map((reason) => panel(`已退回（${reason}）`, done('rejected', { rejectReason: reason }), resolvedHeader)),
    ...END_REASONS.map((reason) => panel(`已失效（${reason}）`, done('verified', { ended: true, endedReason: reason }), resolvedHeader)),
    panel('已撤下', done('withdrawn'), resolvedHeader),
    // 與 src/app/desk/co-owner-consents/[id]/page.tsx 傳給畫面的 notice 相同
    { name: '不是平台營運者', html: html(createElement(CoOwnerConsentReviewPanel, { notice: '只有平台營運者身分能開啟審核台。請從左上角切換身分。' })), userData },
    { name: '載入中', html: html(createElement(InfoSkeleton, { title: '共有人同意書核對', list: { label: NAV_LABEL.desk, href: '/desk' } })), userData },
  ];
}

// ---- 設計系統展示站（/settings/design-system 底下） ----

const noop = () => undefined;

function tokensRenders(): CopyRender[] {
  const vars = loadThemeVars();
  const base: DesignSystemViewInput = { vars, defaultBrand: defaultBrandOf(vars), saved: null, surfaces: brandSurfacesOf(vars) };
  const view = (name: string, input: DesignSystemViewInput = base, over: Partial<DesignSystemViewState> = {}): CopyRender => {
    const effective = input.saved ?? input.defaultBrand;
    const v = designSystemView(input, { input: effective, lastValid: effective, busy: false, ...over }, { onInput: noop, onSave: noop, onReset: noop });
    return { name: `品牌色（${name}）`, html: html(createElement(SingleTemplate, v)), userData: [] };
  };
  return [
    view('預設'),
    view('已存的品牌色', { ...base, saved: '#7a1f1f' }),
    view('色碼格式不對', base, { input: 'xyz' }),
    view('對比不足', base, { input: '#ffffcc', lastValid: '#ffffcc' }),
    view('存檔被拒', base, { serverError: '沒有存成功，請再試一次' }),
    view('已儲存', base, { notice: 'saved' }),
    view('已還原', base, { notice: 'reset' }),
    view('處理中', base, { busy: true }),
    { name: '品牌色 完整頁面', html: html(createElement(DesignSystemSettings, base)), userData: [] },
    { name: '品牌色 不是平台營運者', html: html(createElement(DesignSystemSettings, { kind: 'forbidden' })), userData: [] },
  ];
}

const SHOWCASE_RENDERERS: Record<string, () => CopyRender[]> = {
  '/settings/design-system': () => [
    { name: '總覽', html: html(createElement(DesignSystemOverview, {})), userData: [] },
    { name: '總覽 不是平台營運者', html: html(createElement(DesignSystemOverview, { forbidden: true })), userData: [] },
  ],
  '/settings/design-system/tokens': tokensRenders,
};

const COMPOSITION_RENDERERS: Record<string, () => CopyRender[]> = {
  '/settings/design-system/compositions/shell': () => [
    { name: '外框', html: html(createElement(ShellComposition, {})), userData: [] },
    ...DEMO_STATES.map((state) => ({ name: `外框（${state}）`, html: html(createElement(ShellComposition, { state })), userData: [] as string[] })),
    { name: '外框 不是平台營運者', html: html(createElement(ShellComposition, { forbidden: true })), userData: [] },
  ],
  // 每個情境輪流放到第一個；找不到結果與批次操作要操作後才出現，字由原始碼掃描涵蓋（registry.guard.test.ts）
  '/settings/design-system/compositions/list': () => {
    const { tables = [], ...rest } = demoListComposition({ params: {} });
    return [
      ...tables.map((t) => ({ name: `資料列表（${t.label}）`, html: html(createElement(DashboardListTemplate, { ...rest, tables: [t, ...tables.filter((o) => o !== t)], shell: demoShellView().data })), userData: [] as string[] })),
      ...[{}, ...DEMO_STATES.map((state) => ({ state }))].map((params) => ({ name: `資料列表 ${JSON.stringify(params)}`, html: html(createElement(ListComposition, { params })), userData: [] as string[] })),
      { name: '資料列表 不是平台營運者', html: html(createElement(ListComposition, { forbidden: true })), userData: [] },
    ];
  },
};

const PROTOTYPE_RENDERERS: Record<string, () => CopyRender[]> = {
  '/settings/design-system/prototypes/cases': () => [
    ...PROTOTYPE_SITUATIONS.map((state) => ({ name: `案件列表原型（${state}）`, html: html(createElement(CasesPrototype, { state })), userData: [] as string[] })),
    { name: '案件列表原型 不是平台營運者', html: html(createElement(CasesPrototype, { forbidden: true })), userData: [] },
  ],
  '/settings/design-system/prototypes/cases/[id]': () => [
    // 新增案件的對話框（#1354）：Radix 的對話框在伺服端不畫內容，所以每一種組合的字放 extra 照樣檢查
    ...CREATE_CASE_SITUATIONS.map((state) => {
      const { extra, sourceLabels } = createCaseExtras(state);
      return { name: `新增案件對話框（${state}）`, html: html(createElement(CasesPrototype, { caseId: NEW_CASE_ID, state })), userData: sourceLabels, extra };
    }),
    // 每一種案件狀態一筆，加上包租、轉租（有前提案件）與案件成員身分（別家業者主辦）的那一筆
    ...[...Object.values(STATE_SAMPLES), 'case-3', 'case-4', 'case-17'].map((caseId) => detailRender(caseId)),
    ...CASE_DETAIL_SITUATIONS.map((state) => detailRender('case-1', state)),
    detailRender('case-23', 'member'),
    { name: '案件詳情原型 不是平台營運者', html: html(createElement(CasesPrototype, { caseId: 'case-1', forbidden: true })), userData: [] },
  ],
  // 屋主看包租案件（#1379）：每一種組合各一頁。姓名、物件名稱、主辦與日期是假資料，不算用詞；輪到屋主的事的確認視窗與結果在靜態畫面看不到，放 extra 照樣檢查
  '/settings/design-system/prototypes/case-owner-view': () => [
    ...ownerViewCombos().map((params) => ownerViewRender(params)),
    { name: '屋主看包租案件原型 不是平台營運者', html: html(createElement(OwnerViewPrototype, { params: ownerViewParams({}), forbidden: true })), userData: [] },
  ],
  // 資產主頁與賣掉這棟（#1709）：每個起點與每種狀況各一頁。對話框與記完之後才有的字由原始碼掃描涵蓋（ASSET_SOURCES）
  '/settings/design-system/prototypes/asset-home': () => assetRenders('資產主頁原型', AssetHomePrototype),
  '/settings/design-system/prototypes/asset-sale': () => assetRenders('賣掉這棟原型', AssetSalePrototype),
  '/settings/design-system/prototypes/asset-money': () => assetRenders('現金帳原型', AssetMoneyPrototype),
  '/settings/design-system/prototypes/asset-entry': () => assetRenders('記一筆原型', AssetEntryPrototype, Object.keys(ENTRY_SITUATIONS)),
  '/settings/design-system/prototypes/asset-docs': () => assetRenders('文件原型', AssetDocsPrototype),
  '/settings/design-system/prototypes/asset-matters': () => assetRenders('正在辦的事原型', AssetMattersPrototype),
  '/settings/design-system/prototypes/documents/[id]': () => [{ name: '文件項目的暫用頁', html: html(createElement(CasesPrototype, { documentId: 'case-1~lease.contract' })), userData: [] as string[] }],
  // 登錄物件（#1354）：五種狀況各一頁；送出後的結果與失敗在靜態畫面看不到，放 extra
  '/settings/design-system/prototypes/properties/new': () => [
    ...PROPERTY_NEW_SITUATIONS.map((state) => ({ name: `登錄物件原型（${state}）`, html: html(createElement(PropertiesPrototype, { state })), userData: PROPERTY_USER_DATA, extra: PROPERTY_EXTRA })),
    { name: '登錄物件原型 不是平台營運者', html: html(createElement(PropertiesPrototype, { forbidden: true })), userData: [] },
  ],
  // 簽名框編輯器（#1536）：每一種狀況各一頁。PDF 在瀏覽器才讀，靜態畫面是讀取中；合約頁上的字由 signature-editor.test.ts 檢查
  '/settings/design-system/prototypes/signature-editor': () => [
    ...SIGNATURE_EDITOR_SITUATIONS.map(({ id }) => ({ name: `簽名框編輯器（${id}）`, html: html(createElement(SignatureEditorPrototype, { state: id })), userData: [] as string[] })),
    { name: '簽名框編輯器 不是平台營運者', html: html(createElement(SignatureEditorPrototype, { forbidden: true })), userData: [] },
  ],
  // 只有一位管理員的提醒（#1788）：兩個畫面、四種組織狀況、四種資料狀況各一頁。姓名、email 與地址是假資料，不算用詞
  '/settings/design-system/prototypes/second-admin': () => [
    ...(['members', 'todo'] as const).flatMap((screen) =>
      SECOND_ADMIN_SITUATIONS.flatMap(({ id: state }) =>
        SECOND_ADMIN_DATA_STATES.map(({ id: data }) => {
          const params = secondAdminParams({ screen, state, data });
          const view = secondAdminView(params);
          const userData = [...view.members.flatMap((m) => [m.name, m.email]), ...view.invitations.map((i) => i.email), ...view.todos.map((t) => t.place)];
          return { name: `只有一位管理員的原型（${screen}，${state}，${data}）`, html: html(createElement(SecondAdminPrototype, { params })), userData, extra: [REMINDER.invited] };
        }),
      ),
    ),
    { name: '只有一位管理員的原型 不是平台營運者', html: html(createElement(SecondAdminPrototype, { params: secondAdminParams({}), forbidden: true })), userData: [] },
  ],
  // 紙本簽署確認頁（#1537）：八種狀況各一頁。公司、姓名、地址與文件名稱是假資料，不算用詞。
  // 再確認一次、送出後、送出失敗與內容已更新在互動之後才出現，靜態畫面看不到，放 extra 照樣檢查
  '/settings/design-system/prototypes/paper-confirm': () => [
    ...PAPER_CONFIRM_SITUATIONS.map(({ id }) => ({ name: `紙本簽署確認頁（${id}）`, html: html(createElement(PaperConfirmPrototype, { state: id })), userData: PAPER_CONFIRM_USER_DATA, extra: PAPER_CONFIRM_EXTRA })),
    { name: '紙本簽署確認頁 不是平台營運者', html: html(createElement(PaperConfirmPrototype, { forbidden: true })), userData: [] },
  ],
  // 還沒做原型的頁：原型裡連得到的每一種
  '/settings/design-system/prototypes/[...path]': () =>
    [['registrations', 'prototype-registration'], ['properties'], ['properties', 'asset-6'], ...['title', 'who', 'existing/u1', 'rent/Lu3', 'mandate/M3'].map((page) => ['properties', 'house-managed-0-normal', ...page.split('/')]), ['requests'], ['practice'], ['unknown']].map((path) => ({ name: `暫用頁（${path.join('/')}）`, html: html(createElement(PendingPrototype, { path })), userData: [OWNER_NAME] })).concat([
      { name: '暫用頁 不是平台營運者', html: html(createElement(PendingPrototype, { path: ['practice'], forbidden: true })), userData: [] },
    ]),
};

/**
 * 資產兩頁帶數字的字（單位、金額、日期、件數、地址）是規則檔用紀錄當場組出來的，當成資料，不逐句登記；
 * 下面幾句是把紀錄裡的屋主姓名換成「你」、或拿掉開頭之後的樣子。組句子用的原始字串全部在 ASSET_SOURCES，照樣掃禁用詞。
 */
const ASSET_RECORDS = [
  '過戶不會讓抵押消失，要和買方說好怎麼還清。',
  '你還住著',
  '你自己住',
  '有房貸抵押，沒有查封',
  // 「經過」「文件」「押金」頁籤：每一筆紀錄做了什麼、和誰、誰保管
  '安心代管辦的點交',
  '雙方都簽好了',
  '寄信告訴林小姐了',
  '寄信告訴王先生了',
  '你簽名',
  '寄給安心代管',
  '寄給林小姐',
  // 「資料很長」的三件
  '寄信告訴和平東路國際商務聯合會計師事務所台北第二辦公室了',
  '寄給和平東路國際商務聯合會計師事務所台北第二辦公室',
  '寄給大安文山信義聯合不動產租賃住宅管理顧問',
  '寄給陳林美惠與陳志明（共同承租）',
  '整棟出售',
  '簽了買賣合約',
  '所有權移轉登記完成',
  '房子是買方的了。你自己記的，平台沒有核對',
  '安心代管保管',
  '你保管',
];
function assetRenders(name: string, Page: typeof AssetHomePrototype, more: readonly string[] = []): CopyRender[] {
  const combos = [...ASSET_STARTS.map((start) => assetParams({ start })), ...[...ASSET_SITUATIONS, ...more].map((state) => assetParams({ state }))];
  return [
    ...combos.flatMap((params) => {
      const first = html(createElement(Page, { params, forbidden: false }));
      // 沒選中的頁籤，內容不在靜態畫面裡：每個頁籤各渲染一次。代號從頁籤自己的 id 讀，多一個頁籤時不會漏
      const tabs = [...first.matchAll(/-trigger-([\w-]+)"/g)].map((m) => m[1]);
      return [undefined, ...new Set(tabs)].map((tab) => {
        const page = tab ? html(createElement(Page, { params: { ...params, tab }, forbidden: false })) : first;
        return { name: `${name}（${params.start}，${params.state}${tab ? `，頁籤 ${tab}` : ''}）`, html: page, userData: visibleCopyOf(page).filter((text) => /\d/.test(text) || ASSET_RECORDS.includes(text)) };
      });
    }),
    { name: `${name} 不是平台營運者`, html: html(createElement(Page, { params: assetParams({}), forbidden: true })), userData: [] },
  ];
}

/** 紙本簽署確認頁在互動之後才出現的字：再確認一次（確認與否認）、送出後、送出失敗、內容已更新、載入失敗與連結無法使用。 */
const PAPER_CONFIRM_EXTRA = [
  CONFIRM_TEXT.reviewTitle,
  CONFIRM_TEXT.submitConfirm,
  CONFIRM_TEXT.submitDecline,
  CONFIRM_TEXT.back,
  reviewPrompt('confirmed'),
  reviewPrompt('declined'),
  reasonLabel(),
  gateHint(),
  CONFIRM_BUTTON_LABEL,
  DECLINE_BUTTON_LABEL,
  ...Object.values(DONE_TITLES),
  ...Object.values(FRAME_TEXT),
  PAPER_NOTICE_STALE_MESSAGE,
  PAPER_PROCESSING_FAILED_MESSAGE,
];

/** 登錄物件原型的假資料：填好的表單（送出中、送出失敗）。 */
// 選單裡的段小段名稱是段碼表的真實資料（代號與名稱），選到的那一個也不算用詞
const PROPERTY_USER_DATA = [...Object.values(FILLED_VALUES).filter(Boolean), '金華 二（0201）'];
// 型態的選項（正式頁的型態清單）：關著的選單在靜態畫面看不到，放 extra 照樣檢查；「套房」靠 terms.json 的例外放行
const PROPERTY_EXTRA = ['確定離開這一頁？', '填寫的內容還沒有送出，離開後不會保留。', '離開', '繼續填寫', ...PROPERTY_TYPES];

/**
 * 新增案件對話框的字：每一件資產、每一種業務選出來之後的說明、原因、去處與按鈕（extra）。
 * 來源申請的選項是接受日期（假資料）加租賃單位名稱，不算畫面的用詞，另外回傳（sourceLabels）當資料。
 */
function createCaseExtras(state: string): { extra: string[]; sourceLabels: string[] } {
  const out = new Set<string>();
  const sourceLabels = new Set<string>();
  const add = (view: ReturnType<typeof createCaseView>) => {
    for (const text of [view.title, view.description, view.note, view.notice?.message, view.notice?.link?.label, view.submitLabel]) if (text) out.add(text);
    for (const group of view.groups) {
      for (const field of group.rows.flat()) {
        // 還沒選資產就送出時，資產欄位的錯誤
        if (field.required) out.add(field.required);
        if (field.kind !== 'select') continue;
        for (const o of typeof field.options === 'function' ? field.options(view.values) : field.options) {
          if (field.name === 'source') sourceLabels.add(o.label);
          else out.add(o.label);
        }
      }
    }
  };
  const start = createCaseStart(state);
  add(createCaseView(start.values, { canCreate: start.canCreate, pending: start.pending, serverNotice: start.serverNotice }));
  for (const asset of CREATE_CASE_ASSETS) {
    for (const kind of ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease']) add(createCaseView({ asset: asset.id, kind, source: '' }));
  }
  add(createCaseView({ asset: 'asset-1', kind: 'lease', source: '' }, { pending: true }));
  add(createCaseView({}, { canCreate: false }));
  out.add('建立失敗，請再試一次');
  return { extra: [...out], sourceLabels: [...sourceLabels] };
}

/** 屋主看包租案件原型的每一種組合：業者 2 種，屋主 2 種做法各 5 種狀況，各有送簽之前與之後。 */
function ownerViewCombos(): OwnerViewParams[] {
  return OWNER_VIEW_PHASES.flatMap((phase) => [
    ownerViewParams({ who: 'host', phase }),
    ...OWNER_VIEW_WAYS.flatMap((way) => OWNER_VIEW_SITUATIONS.map((state) => ownerViewParams({ who: 'owner', way, phase, state }))),
  ]);
}

function ownerViewRender(params: OwnerViewParams): CopyRender {
  const view = ownerViewPrototype(params);
  const detail = view.detail ?? {};
  const sections = detail.tabs?.items.flatMap((t) => t.sections ?? []) ?? [];
  const confirms: DetailConfirm[] = sections.flatMap((s) => (s.block.kind === 'confirm' ? [s.block.action] : s.block.kind === 'items' ? s.block.items.flatMap((i) => (i.action ? [i.action] : [])) : []));
  const userData = [
    view.title,
    detail.context ?? '',
    ...(detail.facts ?? []).map((f) => f.value),
    ...sections.flatMap((s) => (s.block.kind === 'table' ? s.block.rows.flatMap((r) => Object.values(r.cells)) : [])),
  ].filter(Boolean);
  return {
    name: `屋主看包租案件原型（${ownerViewHref(params).split('?')[1]}）`,
    html: html(createElement(OwnerViewPrototype, { params })),
    userData,
    extra: confirms.flatMap((c) => [c.dialog.title, c.dialog.description, ...(c.dialog.lines ?? []), c.dialog.confirm, c.dialog.cancel, c.result]),
  };
}

/**
 * 案件詳情原型的一種畫面（#1353）。資產名稱、主辦、成員與日期是假資料，不算用詞（userData）；
 * 確認視窗與確認後的結果在靜態畫面看不到，放 extra 照樣檢查。
 */
function detailRender(caseId: string, state?: string): CopyRender {
  const view = caseDetailPrototype(caseId, state);
  const detail = view.detail ?? {};
  const sections = detail.tabs?.items.flatMap((t) => t.sections ?? []) ?? detail.sections ?? [];
  const confirms: DetailConfirm[] = [...(detail.action ? [detail.action] : []), ...sections.flatMap((s) => (s.block.kind === 'confirm' ? [s.block.action] : []))];
  const userData = [
    view.title,
    detail.context ?? '',
    ...(detail.facts ?? []).map((f) => f.value),
    ...sections.flatMap((s) => (s.block.kind === 'table' ? s.block.rows.flatMap((r) => Object.values(r.cells)) : [])),
    ...sections.flatMap((s) => (s.block.kind === 'pairs' ? s.block.groups.flatMap((g) => g.pairs.flatMap((p) => (typeof p.value === 'string' ? [p.value] : []))) : [])),
  ].filter(Boolean);
  return {
    name: `案件詳情原型（${caseId}${state ? `，${state}` : ''}）`,
    html: html(createElement(CasesPrototype, { caseId, state })),
    userData,
    extra: confirms.flatMap((c) => [c.dialog.title, c.dialog.description, ...(c.dialog.lines ?? []), c.dialog.confirm, c.dialog.cancel, c.result]),
  };
}

/** 資產主頁與賣掉這棟（#1709）的字：規則、假資料、內容與對話框全部寫在這兩個資料夾，掃禁用詞，也是畫面上的字的來源。 */
const ASSET_SOURCES = [
  'src/lib/design-system/prototype-asset/asset-rules.mjs',
  'src/lib/design-system/prototype-asset/asset-view.ts',
  'src/lib/design-system/prototype-asset/book.ts',
  'src/lib/design-system/prototype-asset/case-docs.ts',
  'src/lib/design-system/prototype-asset/confirm-acts.ts',
  'src/lib/design-system/prototype-asset/confirms.ts',
  'src/lib/design-system/prototype-asset/docs-view.ts',
  'src/lib/design-system/prototype-asset/entry-form.ts',
  'src/lib/design-system/prototype-asset/matters-view.ts',
  'src/lib/design-system/prototype-asset/money-view.ts',
  'src/lib/design-system/prototype-asset/form.ts',
  'src/lib/design-system/prototype-asset/laws.ts',
  'src/lib/design-system/prototype-asset/lease-acts.ts',
  'src/lib/design-system/prototype-asset/mandate-acts.ts',
  'src/lib/design-system/prototype-asset/money-rules.ts',
  'src/lib/design-system/prototype-asset/moved-view.ts',
  'src/lib/design-system/prototype-asset/owner-rules.ts',
  'src/lib/design-system/prototype-asset/pages.ts',
  'src/lib/design-system/prototype-asset/sale-rows.ts',
  'src/lib/design-system/prototype-asset/sale-view.ts',
  'src/lib/design-system/prototype-asset/seeds.ts',
  'src/lib/design-system/prototype-asset/store.ts',
  'src/lib/design-system/prototype-asset/title-acts.ts',
  'src/lib/design-system/prototype-asset/title-rules.ts',
  'src/lib/design-system/prototype-asset/ui.ts',
  'src/lib/design-system/prototype-asset/undo.ts',
  'src/lib/design-system/prototype-asset/unit-acts.ts',
  'src/lib/design-system/prototype-asset/view.ts',
  'src/components/asset-prototype/ActButton.tsx',
  'src/components/asset-prototype/AskDialog.tsx',
  'src/components/asset-prototype/Basis.tsx',
  'src/components/asset-prototype/Blocks.tsx',
  'src/components/asset-prototype/ResultNote.tsx',
  'src/components/asset-prototype/use-asset-prototype.tsx',
];

/** 每個已遷移的路由要掃的原始碼，與它的渲染。登記表有、RENDERERS 沒有的路由，registry.guard.test.ts 會失敗。 */
const COPY_SOURCES: Record<string, string[]> = {
  // 應用組合用 shadcn/ui 官方範例的原始碼（#1222）：選單裡的字要打開才看得到，掃原始碼
  '/settings/design-system/compositions/shell': ['src/components/reui/blocks/sidebar-07/nav-user.tsx'],
  '/settings/design-system/compositions/list': [
    'src/components/reui/blocks/tasks/data-table.tsx',
    'src/components/reui/blocks/tasks/data-table-column-header.tsx',
    'src/components/reui/blocks/tasks/data-table-faceted-filter.tsx',
    'src/components/reui/blocks/tasks/data-table-toolbar.tsx',
    'src/components/reui/blocks/tasks/data-table-view-options.tsx',
  ],
  '/desk': ['src/lib/practice-entities/display.ts'],
  '/desk/co-owner-consents/[id]': ['src/lib/co-owner-consent/desk-view.ts', 'src/lib/co-owner-consent/review.ts'],
  '/sublease-consent/[code]': ['src/components/sublease-consent-link/ConsentLinkScreen.tsx', 'src/lib/sublease-consent-delivery/texts.ts'],
  // 簽署人的公開連結頁（#1537）是真實頁面：畫面上的每一段字都登記在 terms.json，沒有 derivedFrom。
  // 只有告知與確認文字（有版本、改字要升版）當資料原樣顯示，列在各畫面的 userData。這裡列畫面元件與文字檔，原始碼裡的字也要登記。
  '/confirm/[code]': [
    'src/components/paper-confirm/OfficialConfirmScreen.tsx',
    'src/components/public-confirm/OfficialScreens.tsx',
    'src/lib/paper-signing/screen-texts.ts',
    'src/lib/public-confirm/frame-texts.ts',
  ],
  // 屋主的申請連結頁（#1538）是真實頁面：畫面上的每一段字都登記在 terms.json，沒有 derivedFrom。
  // 告知全文（有版本，原樣顯示）列在各畫面的 userData。這裡列畫面元件與文字檔，原始碼裡的字也要登記。
  '/request/[code]': [
    'src/components/mandate-requests/official/OwnerLinkPage.tsx',
    'src/components/mandate-requests/official/OwnerRequestScreen.tsx',
    'src/components/mandate-requests/official/PrincipalNoticePanel.tsx',
    'src/components/mandate-requests/official/TranscriptPanel.tsx',
    'src/components/mandate-requests/official/bits.tsx',
    'src/components/mandate-requests/official/texts.ts',
    'src/components/public-confirm/OfficialScreens.tsx',
    'src/lib/public-confirm/frame-texts.ts',
  ],
  '/proxy-confirm/[code]': [
    'src/components/proxy-confirm/ProxyConfirmScreen.tsx',
    'src/components/proxy-confirm/ProxyContactFields.tsx',
    'src/components/proxy-confirm/texts.ts',
    'src/components/public-confirm/OfficialScreens.tsx',
    'src/lib/public-confirm/frame-texts.ts',
  ],
  '/settings/design-system/prototypes/asset-home': ASSET_SOURCES,
  '/settings/design-system/prototypes/asset-sale': ASSET_SOURCES,
  '/settings/design-system/prototypes/asset-money': ASSET_SOURCES,
  '/settings/design-system/prototypes/asset-entry': ASSET_SOURCES,
  '/settings/design-system/prototypes/asset-docs': ASSET_SOURCES,
  '/settings/design-system/prototypes/asset-matters': ASSET_SOURCES,
  // 紙本簽署確認頁（#1537）的展示站原型：畫面元件與外殼的原始碼
  '/settings/design-system/prototypes/paper-confirm': ['src/components/paper-confirm/OfficialConfirmScreen.tsx', 'src/components/paper-confirm/PrototypeFlow.tsx', 'src/components/public-confirm/OfficialScreens.tsx'],
};

/** 展示站的資料檔：畫面上的字寫在這些檔，來源就是它們（CopyPage 的 derivedFrom）。掃禁用詞時也掃它們。 */
const SHOWCASE_DATA = [
  'src/lib/design-system/catalog.ts',
  'src/lib/design-system/showcase-view.ts',
  'src/lib/design-system/demo-shell.ts',
  'src/lib/design-system/demo-list.ts',
  'src/lib/design-system/prototype-cases.ts',
  'src/lib/design-system/prototype-case-detail.ts',
  // 案件詳情的畫面資料，原型與正式頁共用（#1394）：原本寫在 prototype-case-detail.ts 的字搬到這裡
  'src/lib/case-detail/detail-blocks.ts',
  'src/lib/design-system/prototype-owner-view.ts',
  'src/lib/design-system/prototype-case-create.ts',
  'src/lib/design-system/prototype-property-new.ts',
  'src/lib/design-system/prototype-form-situations.ts',
  'src/lib/design-system/prototype-pending.ts',
  'src/lib/design-system/prototype-signature-editor.ts',
  'src/lib/design-system/prototype-paper-confirm.ts',
  'src/lib/design-system/prototype-second-admin.ts',
  // 公開連結頁三頁共用的外殼文字（#1537）
  'src/lib/public-confirm/frame-texts.ts',
  // 簽名框編輯器（#1536）：合約編輯頁用的同一個元件，字寫在元件檔
  'src/components/signature-editor/SignatureEditor.tsx',
  'src/components/signature-editor/EditorPages.tsx',
  'src/components/signature-editor/SeatSummary.tsx',
  'src/components/signature-editor/StaleFields.tsx',
  'src/components/signature-editor/ResultNotice.tsx',
  'src/components/signature-editor/SignatureEditorDemo.tsx',
  // 只有一位管理員的提醒原型（#1788）：成員頁與我的待辦的字寫在元件檔
  'src/components/second-admin/SecondAdminDemo.tsx',
  'src/components/reui/templates/DashboardDetailTemplate.tsx',
  'src/lib/design-system/view.ts',
  'src/lib/design-system/brand.ts',
] as const;
/** 畫面上的字來自這些檔，但它們是全站共用的，不掃禁用詞（狀態名稱與選單名稱的改動是各自的票）：寫在這裡的字有來源，檢查仍然套用在畫面上。 */
// 案件詳情原型（#1353）的字取自正式系統：下一步（和正式頁同一份規則）、案件成員的關係名稱、頁籤、放棄案件與送簽的文字、文件項目的名稱與下一步、期限的依據
const SHOWCASE_SOURCE_ONLY = [
  // 紙本簽署確認頁的個資告知、確認文字與 API 訊息取自系統現有的來源（#1537）。字句由法律文件與 API 決定，不在這裡改
  'src/lib/paper-signing/texts.ts',
  // 確認頁的固定文字，一字不改搬來（#1537）。原文用「契約」，詞彙表的 _Avoid_ 欄列了它；改用詞不在 #1537 範圍，這裡不掃禁用詞
  'src/lib/paper-signing/screen-texts.ts',
  'src/lib/status-presentation.ts',
  'src/lib/types.ts',
  'src/lib/nav/labels.ts',
  'src/lib/case-model/labels.ts',
  'src/lib/case-list/row.ts',
  // 案件列表與新增案件的表格資料、組合規則和正式頁同一份（#1392）
  'src/lib/case-list/tables.ts',
  'src/lib/case-create/dialog-state.ts',
  'src/lib/case-detail/next-step.ts',
  // 委託案件屬性的「到期日」和正式頁同一份規則（#1394）
  'src/lib/case-detail/mandate-end.ts',
  'src/lib/labels/case-labels.ts',
  'src/lib/labels/prerequisite-labels.ts',
  'src/lib/case-detail-tabs.ts',
  'src/lib/labels/case-abandon-labels.ts',
  'src/lib/labels/contract-send-labels.ts',
  'src/lib/contract-doc/actions.ts',
  'src/lib/case-detail/words.ts',
  'src/lib/case-model/definitions/lease.ts',
  'src/lib/case-model/definitions/management.ts',
  'src/lib/case-model/definitions/master-lease.ts',
  'src/lib/case-model/definitions/sublease.ts',
  'src/lib/case-model/definitions/letting-mandate.ts',
  'src/lib/case-model/definitions/shared.ts',
  'src/lib/my-todo/deadline-rules.ts',
  'src/lib/my-todo/real-todo.ts',
  // 登錄物件與新增案件的原型（#1354）：欄位、訊息與擋下的原因取自正式系統
  'src/lib/case-create/businesses.ts',
  'src/lib/case-create/submit.ts',
  'src/lib/cases/creation.ts',
  'src/lib/property-case-entry.ts',
  'src/lib/ownership/gate.ts',
  'src/lib/properties/editor-form.ts',
  'src/lib/properties/register-submit.ts',
  'src/lib/properties/registration-display.ts',
  'src/components/case-create/CreateCaseDialog.tsx',
  'src/components/case-create/CreateCaseForm.tsx',
  // 簽名框的問題，和送簽前檢查同一份（#1536）
  'src/lib/signature-fields-check.ts',
] as const;
const SHOWCASE_PREFIX = '/settings/design-system';
const isShowcase = (route: string) => route.startsWith(SHOWCASE_PREFIX);

export const RENDERERS: Record<string, () => CopyRender[] | Promise<CopyRender[]>> = {
  '/desk': () => {
    const userData = [...DESK_USER_DATA];
    // DeskQueue 只把資料整理成 ListTemplate 的屬性，直接呼叫它取得屬性
    const named = (name: string, props: Parameters<typeof DeskQueue>[0]) => eachViewFirst(DeskQueue(props)).map((r) => ({ name: `${name}（${r.view}）`, html: r.html, userData }));
    return [
      ...named('有項目', { open: deskOpen, resolved: deskResolved }),
      ...named('沒有項目', { open: [], resolved: [] }),
      // 與 src/app/desk/(list)/page.tsx 傳給 DeskQueue 的 notice 相同
      ...named('不是平台營運者', { open: [], resolved: [], notice: '只有平台營運者身分能開啟審核台。請從左上角切換身分。' }),
      { name: '載入中', html: html(createElement(ListSkeleton, { title: NAV_LABEL.desk })), userData },
    ];
  },
  '/desk/co-owner-consents/[id]': async () => [...consentRenders(), ...(await consentFailureRenders())],
  '/sublease-consent/[code]': () => {
    const screen = (name: string, load: PageLoad | null): CopyRender => ({ name, html: html(createElement(ConsentLinkScreen, { code: 'A'.repeat(43), load, onReload: () => undefined })), userData: ['甲租賃公司', '臺北市某路 1 號'] });
    return [
      screen('有效的連結', { kind: 'ready', view: { practice_name: '甲租賃公司', property_address: '臺北市某路 1 號' } }),
      screen('無效的連結', { kind: 'invalid', message: DELIVERY_LINK_INVALID_MESSAGE }),
      screen('載入失敗', { kind: 'failed' }),
      screen('載入中', null),
    ];
  },
  '/confirm/[code]': () => paperConfirmRenders(),
  '/proxy-confirm/[code]': () => proxyConfirmRenders(),
  '/request/[code]': () => ownerRequestRenders(),
  ...SHOWCASE_RENDERERS,
  ...COMPOSITION_RENDERERS,
  ...PROTOTYPE_RENDERERS,
};


/** 紙本簽署確認頁（#1537）：正式頁用的畫面元件，每一種狀態各一頁。公司、姓名、地址與文件名稱是假資料，不算用詞。 */
function paperConfirmRenders(): CopyRender[] {
  const view = (situation: 'normal' | 'long' | 'no-address') => {
    const v = paperConfirmDemoView(situation);
    if (!v) throw new Error(`${situation} 沒有資料`);
    return v;
  };
  // 個資告知與確認文字是同意紀錄的文字：由法律文件決定、有版本，原樣顯示，不是畫面的用詞（和代辦確認頁同一個做法）
  const paperConsentRecord = (['normal', 'long'] as const).flatMap((situation) => [...view(situation).notice.paragraphs, view(situation).statement.text]);
  const noop = () => undefined;
  const handlers = { onAcknowledge: noop, onStart: noop, onReason: noop, onBack: noop, onSubmit: noop, onReload: noop };
  const screen = (name: string, state: PaperScreenState): CopyRender => ({ name: `紙本簽署確認頁（${name}）`, html: html(createElement(OfficialConfirmScreen, { scanHref: '/scan', state, handlers })), userData: [...PAPER_CONFIRM_USER_DATA, ...paperConsentRecord, '不是我簽的', '0 / 200', '5 / 200'], extra: PAPER_CONFIRM_EXTRA });
  const review = (answer: 'confirmed' | 'declined', extra: object = {}) => ({ answer, reason: '', submitting: false, error: null, ...extra });
  const ready = (v: ReturnType<typeof paperConfirmDemoView> & object, extra: object = {}): PaperScreenState => ({ phase: 'ready', view: v, acknowledged: true, review: null, ...extra });
  return [
    screen('可以確認，未勾選', ready(view('normal'), { acknowledged: false })),
    screen('沒有地址', ready(view('no-address'))),
    screen('資料很長', ready(view('long'))),
    screen('再確認：確認', ready(view('normal'), { review: review('confirmed') })),
    screen('再確認：否認', ready(view('normal'), { review: review('declined', { reason: '不是我簽的' }) })),
    screen('送出中', ready(view('normal'), { review: review('declined', { submitting: true }) })),
    screen('送出失敗', ready(view('normal'), { review: review('confirmed', { error: { kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE } }) })),
    screen('內容已更新', ready(view('normal'), { review: review('confirmed', { error: { kind: 'stale', message: PAPER_NOTICE_STALE_MESSAGE } }) })),
    screen('送出後：確認', { phase: 'done', outcome: 'confirmed' }),
    screen('送出後：否認', { phase: 'done', outcome: 'declined' }),
    screen('連結無法使用', { phase: 'invalid', message: PAPER_CONFIRM_INVALID_MESSAGE }),
    screen('載入失敗', { phase: 'failed' }),
    screen('載入中', { phase: 'loading' }),
  ];
}

/** 謄本表單的欄位錯誤與送件失敗的句子（lib/ownership/transcript-client.ts）：靜態畫面看不到，使用者會讀到。 */
const TRANSCRIPT_CLIENT_TEXTS: string[] = [
  transcriptFileError(null),
  transcriptFileError({ name: 'a.docx', size: 1 }),
  claimedOwnerError(''),
  acquiredAtError('', '2026-01-01'),
  acquiredAtError('2026-02-01', '2026-01-01'),
  trustFieldError('registeredOwner', ''),
  trustFieldError('registeredOwner', 'x'.repeat(501)),
  claimedOwnerError('x'.repeat(101)),
  (interpretTranscriptResponse(500, {}) as { message: string }).message,
  (interpretTranscriptResponse(409, {}) as { message: string }).message,
  (interpretConsentResponse(500, {}) as { message: string }).message,
].filter((t): t is string => t !== null);

/** 屋主的申請連結頁（#1538）：連結頁的各種進入狀態，與綁定後的確認頁每一種申請狀態。業者、物件、地址與告知全文是假資料。 */
function ownerRequestRenders(): CopyRender[] {
  const noop = () => undefined;
  const userData = [...FIXTURE_USER_DATA, DRAFT_NOTICE_TEXT, PRINCIPAL_NOTICE_TEXT, ...DRAFT_NOTICE_TEXT.split('\n'), ...PRINCIPAL_NOTICE_TEXT.split('\n'), '物件資料告知', '申請送出者資料告知'];
  const code = 'A'.repeat(43);
  const page = (name: string, load: Parameters<typeof OwnerLinkPage>[0]['load']): CopyRender => ({ name: `屋主申請連結頁（${name}）`, html: html(createElement(OwnerLinkPage, { code, load })), userData });
  const view = linkViewFixture();
  const flow = (name: string, request: ReturnType<typeof requestFixture>, extra: Partial<Parameters<typeof OwnerRequestScreen>[0]> = {}): CopyRender => ({
    name: `屋主確認頁（${name}）`,
    html: html(createElement(OwnerRequestScreen, { request, onChange: noop, initialNotice: principalNoticeFixture(false), ...extra })),
    userData,
    // 靜態畫面看不到、使用者會讀到的字：確認視窗的內容
    extra: [OWNER_END_CONFIRM_TEXT, SUBMITTED_TEXT, WITHDRAWN_TEXT, ENDED_TEXT, NOTICE_STALE_TEXT, ...Object.values(TRANSCRIPT_OUTCOME_TEXT).filter((t): t is string => t !== null), NETWORK_RETRY_TEXT, CLAIM_EXPIRED_TEXT, CLAIM_FAILED_TEXT, CLAIM_NETWORK_TEXT, ...TRANSCRIPT_CLIENT_TEXTS, noticeFailureText(undefined), WITHDRAW_FAILED_TEXT, decisionErrorText('not_pending', undefined, END_FAILED_TEXT), END_FAILED_TEXT],
  });
  const draft = { draft: draftFixture(), consent_notice: consentNoticeFixture() };
  const submittable = optionsFixture({ U1: 'submittable', U2: 'in_review', U3: 'not_passed', U4: 'no_transcript' });
  const submitted = { submitted_at: '2026-11-11T02:00:00.000Z', unit_ids: ['U1'], progress: 'submitted' as const, confirmed_unit_id: 'U1', principal_notice: { recorded: true, is_submitter: true } };
  const agreed = { initialNotice: principalNoticeFixture(true) };
  const emptyTrust = { registeredOwner: '', relatedParties: '', registrationStatus: '', leaseClause: '' };
  return [
    // 信託登記的四項資料：勾選「謄本顯示信託登記」之後才出現，靜態的確認頁畫不出來，另外渲染
    { name: '屋主確認頁（謄本的信託登記四項）', html: html(createElement(TrustFields, { trust: emptyTrust, errors: {}, onChange: noop, onBlur: noop })), userData: [...userData, trustCountText(0, TRUST_FIELD_MAX)] },
    page('連結無法使用', { kind: 'invalid' }),
    page('還沒登入', { kind: 'anonymous', view }),
    page('登入的不是屋主', { kind: 'not_owner', view }),
    page('登入後綁定中', { kind: 'owner', view }),
    page('第一次登入要建立屋主帳號', { kind: 'no_identity', view }),
    flow('代填資料，業者沒有代傳謄本', requestFixture(draft), { options: null }),
    flow('代填資料，業者代傳了謄本', requestFixture({ ...draft, has_transcript: true }), { options: optionsFixture({}) }),
    flow('沒有代填資料，沒有租賃單位', requestFixture(), { options: optionsFixture({}) }),
    flow('已確認代填，待交謄本', requestFixture({ confirmed_unit_id: 'U1', progress: 'confirmed_awaiting_transcript' }), { options: optionsFixture({ U1: 'no_transcript' }) }),
    flow('平台核對中', requestFixture({ confirmed_unit_id: 'U1', progress: 'under_review' }), { options: optionsFixture({ U1: 'in_review' }) }),
    flow('核對沒通過', requestFixture({ confirmed_unit_id: 'U1', progress: 'not_passed' }), { options: optionsFixture({ U1: 'not_passed' }) }),
    flow('能送出，告知還沒同意', requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), { options: submittable }),
    flow('能送出，告知已同意', requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), { options: submittable, ...agreed }),
    flow('能送出，告知已同意，沒選租賃單位', requestFixture({ confirmed_unit_id: null, progress: 'ready_to_submit' }), { options: submittable, ...agreed }),
    flow('能送出，只能查看的身分', requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), { options: submittable, canConsent: false, initialNotice: { state: null } }),
    flow('已送出，待業者接受', requestFixture({ ...submitted, status: 'pending_practice' }), { options: submittable, ...agreed }),
    flow('已送出，補同意告知', requestFixture({ ...submitted, status: 'pending_practice', principal_notice: { recorded: false, is_submitter: true } }), { options: submittable }),
    flow('已送出，不是送出者', requestFixture({ ...submitted, status: 'pending_practice', principal_notice: { recorded: false, is_submitter: false } }), { options: submittable }),
    flow('已送出，只能查看的身分', requestFixture({ ...submitted, status: 'pending_practice', principal_notice: { recorded: false, is_submitter: true } }), { options: submittable, canConsent: false }),
    flow('已接受', requestFixture({ ...submitted, status: 'accepted', accepted_at: '2026-11-12T02:00:00.000Z' }), { options: submittable, ...agreed }),
    flow('業者未接受', requestFixture({ ...submitted, status: 'declined', closed_at: '2026-11-12T02:00:00.000Z', closed_by: 'practice' }), { options: submittable, ...agreed }),
    flow('已收回', requestFixture({ ...submitted, status: 'withdrawn', withdrawn_at: '2026-11-12T02:00:00.000Z' }), { options: submittable, ...agreed }),
    flow('已結束，業者結束', requestFixture({ ...submitted, status: 'ended', closed_at: '2026-11-13T02:00:00.000Z', closed_by: 'practice' }), { options: submittable, ...agreed }),
    flow('已結束，屋主結束', requestFixture({ ...submitted, status: 'ended', closed_at: '2026-11-13T02:00:00.000Z', closed_by: 'owner' }), { options: submittable, ...agreed }),
    flow('已過期，有登錄過的租賃單位', requestFixture({ status: 'expired', progress: null }), { options: submittable }),
    flow('已過期，沒有租賃單位', requestFixture({ status: 'expired', progress: null }), { options: optionsFixture({}) }),
  ];
}

/** 代辦申請確認頁（#1537）：每一種狀態各一頁。公司、屋主姓名、地址、建號與統一編號是假資料。 */
function proxyConfirmRenders(): CopyRender[] {
  const data = proxyApiData();
  const management = parseProxyView(data);
  const masterLease = parseProxyView({ ...data, kind: 'master_lease', kind_label: '住宅包租申請' });
  const contactView = parseProxyContactView(proxyContactApiData());
  if (!management || !masterLease || !contactView) throw new Error('代辦確認頁的假資料不合格');
  const noop = () => undefined;
  const handlers = { onConsent: noop, onConfirm: noop, onStartDecline: noop, onSubmitDecline: noop, onBack: noop, onReload: noop, onContactChange: noop, onContactBlur: noop, onSubmitContact: noop };
  // 告知、確認文字與同意句是同意紀錄的文字：由伺服端與法律文件決定、有版本（字句改版要升版），原樣顯示，不是畫面的用詞，所以和使用者的資料一樣不比對登記表
  const consentRecord = [
    ...management.notice.paragraphs,
    management.transcript_notice.title,
    management.transcript_notice.text,
    management.principal_notice.title,
    management.principal_notice.text,
    ...management.statement.sentences,
    management.statement.consent_sentence,
    ...masterLease.notice.paragraphs,
    ...contactView.notice.lines,
    contactView.consent_sentence,
  ].flatMap((text) => [text, ...text.split('\n')]);
  const userData = [PROXY_PRACTICE, data.practice.tax_id, data.owner_name, data.property.address, data.property.building_text, ...consentRecord];
  const screen = (name: string, state: ProxyScreenState): CopyRender => ({ name: `代辦申請確認頁（${name}）`, html: html(createElement(ProxyConfirmScreen, { state, handlers })), userData });
  const ready = (view: NonNullable<typeof management>, extra: object = {}): ProxyScreenState => ({ phase: 'ready', view, consented: false, step: 'choose', submitting: false, error: null, updated: false, contact: proxyEmptyContact(), contactErrors: {}, ...extra });
  const contact = (extra: object = {}): ProxyScreenState => ({ phase: 'contact', view: contactView, contact: proxyEmptyContact(), contactErrors: {}, consented: false, submitting: false, error: null, updated: false, ...extra });
  // 欄位的錯誤用規則檔的原句：三欄都沒填
  const contactFieldErrors = proxyContactIssues(proxyEmptyContact());
  return [
    screen('委託管理，未勾選', ready(management)),
    screen('委託管理，已勾選', ready(management, { consented: true })),
    screen('委託管理，欄位有錯', ready(management, { consented: true, contactErrors: contactFieldErrors })),
    screen('住宅包租', ready(masterLease)),
    screen('版本更新後重新載入', ready(management, { updated: true })),
    screen('送出失敗', ready(management, { consented: true, error: { message: '暫時無法完成，請稍後再按一次。' } })),
    screen('送出中', ready(management, { consented: true, submitting: true })),
    screen('否認的第二步', ready(management, { step: 'decline' })),
    screen('否認送出失敗', ready(management, { step: 'decline', error: { message: '暫時無法完成，請稍後再按一次。' } })),
    screen('補填頁', contact()),
    screen('補填頁，已勾選且欄位有錯', contact({ consented: true, contactErrors: contactFieldErrors })),
    screen('補填頁，送出失敗', contact({ consented: true, error: { message: '暫時無法完成，請稍後再按一次。' } })),
    screen('送出後：確認', { phase: 'done', outcome: 'confirmed' }),
    screen('送出後：否認', { phase: 'done', outcome: 'declined' }),
    screen('送出後：補填', { phase: 'done', outcome: 'filled' }),
    screen('連結無法使用', { phase: 'invalid', message: PROXY_LINK_INVALID_MESSAGE }),
    screen('載入失敗', { phase: 'failed' }),
    screen('載入中', { phase: 'loading' }),
  ];
}

export function copyPages(): CopyPage[] {
  return ROUTE_REGISTRY.filter((e) => e.status === 'migrated').map((e) => ({
    route: e.route,
    files: [e.page, ...e.mains, ...stateFilesOf(e.page), ...(COPY_SOURCES[e.route] ?? []), ...(isShowcase(e.route) ? SHOWCASE_DATA : [])],
    derivedFrom: isShowcase(e.route) ? [...SHOWCASE_DATA, ...SHOWCASE_SOURCE_ONLY, ...(COPY_SOURCES[e.route] === ASSET_SOURCES ? ASSET_SOURCES : [])] : [],
    renders: RENDERERS[e.route] ?? (() => []),
  }));
}

const UI_DIR = 'src/components/reui/ui';

/**
 * 每個已遷移的頁面共用的版型原始碼：頁面範本與組合元件（DESIGN_SYSTEM_DIRS），加上它們匯入的基礎元件（src/components/reui/ui，連同基礎元件之間的匯入）。
 * 基礎元件裡寫死的字（例如給報讀器讀的名稱）也是使用者會讀到的字。
 */
export function sharedTemplateFiles(): string[] {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
  const own = DESIGN_SYSTEM_DIRS.flatMap((dir) => readdirTsx(dir));
  const seen = new Set<string>();
  const queue = [...own];
  while (queue.length > 0) {
    const file = queue.pop()!;
    const inUi = file.startsWith(`${UI_DIR}/`);
    for (const m of read(file).matchAll(/from '(@\/components\/reui\/ui\/|\.\/)([\w-]+)'/g)) {
      if (m[1] === './' && !inUi) continue;
      const target = `${UI_DIR}/${m[2]}.tsx`;
      if (existsSync(join(process.cwd(), target)) && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return [...own, ...[...seen].sort()];
}

function readdirTsx(dir: string): string[] {
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const entry of readdirSync(join(process.cwd(), rel), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) visit(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.(test|fixture)\.tsx?$/.test(entry.name)) out.push(path);
    }
  };
  visit(dir);
  return out.sort();
}
