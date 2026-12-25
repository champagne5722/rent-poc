import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import type { SignatureEditorDemoProps } from '@/components/signature-editor/SignatureEditorDemo';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';
import { defaultFieldRect } from '@/lib/signature-layout';
import { DEFAULT_ROUTING, evaluateRouting } from '@/lib/signature-routing';
import type { SignatureField, SignerRole } from '@/lib/types';
import { PROTOTYPE_MARK, prototypeShell } from './prototype-cases';

// 展示站的簽名框編輯器（#1536）：合約編輯頁用的同一個元件，配示範合約 PDF 與示範席位。假資料，變更只留在畫面上。

export const SIGNATURE_EDITOR_HREF = `${DESIGN_SYSTEM_HREF}/prototypes/signature-editor`;
/** 示範合約 PDF（src/app/api/settings/design-system/sample-contract/route.ts）。 */
export const SAMPLE_CONTRACT_HREF = '/api/settings/design-system/sample-contract';

export const SIGNATURE_EDITOR_SITUATIONS = [
  { id: 'normal', label: '可以操作' },
  { id: 'empty', label: '沒有簽名框' },
  { id: 'long', label: '資料很長' },
  { id: 'overlap', label: '簽名框重疊' },
  { id: 'stale', label: '要刪除的簽名框' },
  { id: 'readonly', label: '唯讀' },
  { id: 'preview', label: '只看預覽' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '讀取失敗' },
  { id: 'refresh', label: '預覽沒有更新' },
] as const;
type Situation = (typeof SIGNATURE_EDITOR_SITUATIONS)[number]['id'];

const routed = evaluateRouting(DEFAULT_ROUTING, 'lease');
if (!routed.ok) throw new Error('示範的分流條件算不出簽署席位');
const SEATS = routed.seats;
const seatIdOf = (role: SignerRole) => SEATS.find((seat) => seat.role === role)?.ruleId;

const box = (id: string, signer: SignerRole, page: number, over: Partial<SignatureField> = {}): SignatureField => {
  const slot = seatIdOf(signer);
  return { id, signer, ...(slot ? { slot } : {}), page, ...defaultFieldRect({ signer, slot, seats: SEATS.map((seat) => ({ role: seat.role, slot: seat.ruleId })), page, signaturePage: page, existing: [] }), ...over };
};
const LESSOR = box('sample-a', 'party_a', 0, { x: 0.1, y: 0.2 });
const TENANT = box('sample-b', 'party_b', 0, { x: 0.55, y: 0.2 });

const FIELDS: Record<Situation, SignatureField[]> = {
  normal: [LESSOR],
  empty: [],
  // 前四頁每一頁都有兩位簽署人各三個框
  long: [0, 1, 2, 3].flatMap((page) => [0.2, 0.4, 0.6].flatMap((y, i) => [box(`long-a-${page}-${i}`, 'party_a', page, { x: 0.1, y }), box(`long-b-${page}-${i}`, 'party_b', page, { x: 0.55, y })])),
  overlap: [LESSOR, { ...TENANT, x: LESSOR.x + 0.05 }],
  // 頁數變少之後留在後面的框，與改成沒有執業人員之後留下的框
  stale: [LESSOR, TENANT, box('sample-gone', 'party_b', 97), box('sample-orphan', 'practitioner', 0, { x: 0.1, y: 0.5 })],
  readonly: [LESSOR, TENANT],
  preview: [LESSOR],
  loading: [LESSOR],
  error: [LESSOR],
  refresh: [LESSOR],
};

/** 示範合約的網址。載入中是還沒有網址；讀取失敗用一個不存在的網址，走真的失敗路徑。 */
const SOURCES: Partial<Record<Situation, string | null>> = { long: `${SAMPLE_CONTRACT_HREF}?content=long`, loading: null, error: `${SAMPLE_CONTRACT_HREF}/missing` };

const situationOf = (state: string | string[] | undefined): Situation => SIGNATURE_EDITOR_SITUATIONS.find((s) => s.id === state)?.id ?? 'normal';

/** 外框：標題、假資料的標示與狀況切換。 */
export function signatureEditorPrototype(state: string | string[] | undefined): PrototypeTemplateProps {
  const current = situationOf(state);
  return {
    title: '簽名框編輯器',
    mark: PROTOTYPE_MARK,
    shell: prototypeShell(),
    parent: { label: NAV_LABEL.designSystem, href: DESIGN_SYSTEM_HREF },
    situations: {
      label: '切換要看的狀況',
      current,
      options: SIGNATURE_EDITOR_SITUATIONS.map((s) => ({ ...s, href: s.id === 'normal' ? SIGNATURE_EDITOR_HREF : `${SIGNATURE_EDITOR_HREF}?state=${s.id}` })),
    },
  };
}

/** 編輯器的示範資料。id 是狀況：換狀況就重新開始，上一種狀況的變更不留下來。 */
export function signatureEditorDemo(state: string | string[] | undefined): SignatureEditorDemoProps & { id: string } {
  const current = situationOf(state);
  return {
    id: current,
    title: '示範合約',
    source: SOURCES[current] === undefined ? SAMPLE_CONTRACT_HREF : SOURCES[current],
    fields: FIELDS[current],
    seats: SEATS,
    contractType: 'lease',
    method: current === 'preview' ? null : 'online',
    readOnly: current === 'readonly',
    // 預覽沒有更新：先讀得到，按「換一份合約」之後換成讀不到的網址（每次加版本參數，和合約頁存檔後換網址一樣）
    ...(current === 'refresh' ? { otherSource: `${SAMPLE_CONTRACT_HREF}/missing` } : {}),
  };
}
