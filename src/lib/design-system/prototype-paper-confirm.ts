import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { PAPER_LINK_INVALID_MESSAGE, PAPER_NOTICE_VERSION, PAPER_PROCESSING_FAILED_MESSAGE, PAPER_STATEMENT_TEXT, PAPER_STATEMENT_VERSION, noticeParagraphsFor } from '@/lib/paper-signing/texts';
import { PROTOTYPE_MARK, PROTOTYPES_HREF, prototypeShell } from './prototype-cases';

// 展示站的紙本簽署確認頁（#1537，ADR-0121 決議 3）：簽署人從信件或簡訊的連結進來，用手機確認紙本契約是不是自己簽的，不用登入。
// 假資料，送出用假的回應，不呼叫 API。畫面是正式頁會用的元件（src/components/paper-confirm/OfficialConfirmScreen.tsx），使用者認可後正式頁直接用它。
// 個資告知、確認文字與兩個訊息取自系統現有的來源（lib/paper-signing/texts.ts）；姓名、公司、地址是明顯的示範值。
// 資料的形狀和 ConfirmationView（components/paper-confirm/api.ts）相同，由元件旁的測試用 parseView 檢查。規則層不匯入畫面元件，所以這裡不引用那個型別。

export const PAPER_CONFIRM_HREF = `${PROTOTYPES_HREF}/paper-confirm`;
/** 示範合約 PDF（src/app/api/settings/design-system/sample-contract/route.ts）：掃描檔的連結開啟它。 */
export const PAPER_CONFIRM_SCAN_HREF = '/api/settings/design-system/sample-contract';
/** 假的回應要等多久（毫秒）。這段時間畫面是「送出中」，不能重複送出，也不能返回。 */
export const PAPER_CONFIRM_FAKE_DELAY_MS = 1200;
/** 在載入失敗與內容已更新的畫面按「重新整理頁面」之後，假的載入要等多久（毫秒）。 */
export const PAPER_CONFIRM_RELOAD_DELAY_MS = 800;

export const PAPER_CONFIRM_SITUATIONS = [
  { id: 'normal', label: '可以確認' },
  { id: 'no-address', label: '沒有地址' },
  { id: 'long', label: '資料很長' },
  { id: 'loading', label: '載入中' },
  { id: 'invalid', label: '連結無法使用' },
  { id: 'failed', label: '載入失敗' },
  { id: 'submit-failed', label: '送出失敗' },
  { id: 'stale', label: '內容已更新' },
] as const;
export type PaperConfirmSituation = (typeof PAPER_CONFIRM_SITUATIONS)[number]['id'];

export const paperConfirmSituationOf = (state: string | string[] | undefined): PaperConfirmSituation => PAPER_CONFIRM_SITUATIONS.find((s) => s.id === state)?.id ?? 'normal';

/** 確認頁的資料，形狀和 ConfirmationView 相同。 */
export interface PaperConfirmDemoView {
  practice_name: string;
  document_name: string;
  party_a: { title: string; name: string };
  party_b: { title: string; name: string };
  property_address: string;
  signed_on: string;
  seat_title: string;
  notice: { version: string; paragraphs: string[] };
  statement: { version: string; text: string };
}

const NORMAL = {
  practice_name: '示範租賃管理股份有限公司',
  document_name: '住宅租賃契約書',
  party_a: { title: '出租人', name: '示範姓名甲' },
  party_b: { title: '承租人', name: '示範姓名乙' },
  property_address: '示範市示範區示範路 1 號 3 樓',
  signed_on: '2026-11-01',
  seat_title: '承租人',
} as const;

/** 資料很長：公司名、姓名、地址與文件名稱都很長，其中夾一段沒有空白的英數字，窄螢幕也不能撐出橫向捲動。 */
const LONG = {
  practice_name: '示範國際不動產租賃管理顧問股份有限公司臺北市大安區信義分公司第三營業處（示範用的超長公司名稱）',
  document_name: '示範用的超長文件名稱（含補充協議）DEMO-CONTRACT-2026-VERY-LONG-NAME-WITHOUT-ANY-SPACES-FOR-OVERFLOW-CHECK',
  party_a: { title: '出租人', name: '歐陽示範上官示範慕容示範司馬示範諸葛示範夏侯示範皇甫示範' },
  party_b: { title: '承租人', name: '尉遲示範公孫示範軒轅示範令狐示範宇文示範長孫示範' },
  property_address: '示範市示範區示範路二段一百二十三巷四十五弄六十七號八樓之九（含地下二層平面車位編號一三七與機車位編號二四）',
  signed_on: '2026-11-01',
  seat_title: '承租人',
} as const;

/** 這一種狀況的資料。載入中、連結無法使用與載入失敗沒有資料，回傳 null。 */
export function paperConfirmDemoView(situation: PaperConfirmSituation): PaperConfirmDemoView | null {
  if (situation === 'loading' || situation === 'invalid' || situation === 'failed') return null;
  const base = situation === 'long' ? LONG : NORMAL;
  return {
    ...base,
    property_address: situation === 'no-address' ? '' : base.property_address,
    notice: { version: PAPER_NOTICE_VERSION, paragraphs: noticeParagraphsFor(base.practice_name) },
    statement: { version: PAPER_STATEMENT_VERSION, text: PAPER_STATEMENT_TEXT },
  };
}

/** 連結無法使用的畫面用 API 現有的訊息。 */
export const PAPER_CONFIRM_INVALID_MESSAGE = PAPER_LINK_INVALID_MESSAGE;
/** 內容已更新：API 的 409 訊息，和 route-support.ts 的 PAPER_NOTICE_STALE_MESSAGE 同一句。 */
export { PAPER_NOTICE_STALE_MESSAGE as PAPER_CONFIRM_STALE_MESSAGE } from '@/lib/paper-signing/texts';

export type PaperConfirmFakeResult = { kind: 'done' } | { kind: 'retry'; message: string } | { kind: 'stale'; message: string };

/**
 * 送出時假的回應（等 PAPER_CONFIRM_FAKE_DELAY_MS 之後回來）。
 * attempt 是這個畫面第幾次送出（從 1 算起）。送出失敗：第一次失敗，選擇與已填的原因保留，按鈕仍能按，再按一次就成功。
 * 內容已更新：每次都回報內容已更新，要按「重新整理頁面」回到這個狀況的開頭。其他狀況送出成功。
 */
export function paperConfirmFakeResult(situation: PaperConfirmSituation, staleMessage: string, attempt = 1): PaperConfirmFakeResult {
  if (situation === 'submit-failed' && attempt === 1) return { kind: 'retry', message: PAPER_PROCESSING_FAILED_MESSAGE };
  if (situation === 'stale') return { kind: 'stale', message: staleMessage };
  return { kind: 'done' };
}

/** 示範資料（公司、姓名、地址、文件名稱）不算畫面的用詞，文字檢查排除它們。 */
export const PAPER_CONFIRM_USER_DATA: readonly string[] = [
  ...new Set(
    [NORMAL, LONG].flatMap((v) => [v.practice_name, v.document_name, v.party_a.name, v.party_b.name, v.property_address]),
  ),
];

const SITUATION_HREF = (id: PaperConfirmSituation) => (id === 'normal' ? PAPER_CONFIRM_HREF : `${PAPER_CONFIRM_HREF}?state=${id}`);

/** 外框：標題、假資料的標示與狀況切換。內容沒有後台的側欄與頁首（主元件傳入 standalone），只有簽署人看到的整頁。 */
export function paperConfirmPrototype(state: string | string[] | undefined): PrototypeTemplateProps {
  const current = paperConfirmSituationOf(state);
  return {
    title: '紙本簽署確認頁',
    mark: PROTOTYPE_MARK,
    shell: prototypeShell(),
    situations: {
      label: '切換要看的狀況',
      showLabel: true,
      current,
      options: PAPER_CONFIRM_SITUATIONS.map((s) => ({ ...s, href: SITUATION_HREF(s.id) })),
    },
  };
}
