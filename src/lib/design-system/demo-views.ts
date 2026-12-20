import type { InfoTemplateProps } from '@/components/reui/templates/InfoTemplate';
import type { ListRowData, ListTemplateProps } from '@/components/reui/templates/ListTemplate';
import type { SingleTemplateProps } from '@/components/reui/templates/SingleTemplate';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';

// 三種版型的示範頁（#1132）：租賃管理業者的日常情境，固定的示範資料，不讀資料庫、不送出任何東西。
// 列表示範點一列進資訊頁示範（詳情），頁首的「建立合約」進資訊頁示範（引導式建立），走一遍三種版型之間的動線。

export const SINGLE_DEMO_HREF = `${DESIGN_SYSTEM_HREF}/templates/single`;
export const LIST_DEMO_HREF = `${DESIGN_SYSTEM_HREF}/templates/list`;
export const INFO_DEMO_HREF = `${DESIGN_SYSTEM_HREF}/templates/info`;

/** 三個示範頁的頁首：設計系統 › 版型 › 版型名稱。「版型」連到總覽的版型區段。 */
const CRUMB = { label: NAV_LABEL.designSystem, href: DESIGN_SYSTEM_HREF, trail: [{ label: '版型', href: `${DESIGN_SYSTEM_HREF}#single-templates` }] };

export function demoSingleView(): SingleTemplateProps {
  return {
    title: '單欄',
    crumb: CRUMB,
    variant: 'settings',
    sections: [
      {
        id: 'org',
        title: '組織資料',
        rows: [
          { id: 'name', label: '組織名稱', value: { kind: 'text', text: '安心租賃管理股份有限公司' } },
          { id: 'tax', label: '統一編號', value: { kind: 'text', text: '24536817' } },
          { id: 'rep', label: '代表人', value: { kind: 'text', text: '陳建宏' } },
          { id: 'credential', label: '租賃住宅管理業登記', description: '送簽合約前必須通過', value: { kind: 'check', pass: true, status: '通過', text: '2026-10-02 核對' } },
        ],
      },
      {
        id: 'signing',
        title: '簽約',
        rows: [
          { id: 'sender', label: '簽約信的寄件人名稱', value: { kind: 'text', text: '安心租賃管理' } },
          { id: 'order', label: '簽署順序', description: '承租人先簽，出租人後簽', value: { kind: 'text', text: '承租人 → 出租人' } },
          { id: 'expire', label: '簽約連結的有效期限', value: { kind: 'text', text: '7 天' } },
        ],
      },
      {
        id: 'notify',
        title: '通知',
        rows: [
          { id: 'renew', label: '租約到期前通知屋主', value: { kind: 'text', text: '到期前 30 天' } },
          { id: 'rent', label: '租金逾期通知', value: { kind: 'text', text: '逾期 3 天' } },
        ],
      },
    ],
  };
}

const row = (id: string, title: string, details: string[], status: ListRowData['status'], trailing?: ListRowData['trailing']): ListRowData => ({ id, href: INFO_DEMO_HREF, title, details, status, trailing });

const ROWS: readonly ListRowData[] = [
  row('c1', '信義路三段 120 號 5 樓', ['租賃合約', '屋主 王小明'], { label: '簽署中', tone: 'progress' }, { text: '等 2 天' }),
  row('c2', '民生東路二段 88 號 3 樓之 2', ['包租合約', '屋主 陳美玲'], { label: '簽署中', tone: 'progress' }, { text: '等 6 天', warn: true }),
  row('c3', '中山北路一段 33 號 7 樓', ['委託管理合約', '屋主 張家豪'], { label: '已完成', tone: 'success' }),
  row('c4', '新北市板橋區文化路一段 188 巷 25 弄 7 號 12 樓之 3', ['轉租合約', '承租人 歐陽志明'], { label: '草稿', tone: 'neutral' }),
  row('c5', '復興南路一段 250 號 9 樓', ['租賃合約', '屋主 林淑芬'], { label: '已退回', tone: 'error' }),
];

export function demoListView(): ListTemplateProps {
  return {
    title: '列表',
    crumb: CRUMB,
    action: { label: '建立合約', href: `${INFO_DEMO_HREF}?mode=guided` },
    views: [
      { id: 'all', label: '全部', rows: ROWS, emptyText: '還沒有合約。物件通過審核後，就能從物件建立第一份合約。' },
      { id: 'signing', label: '簽署中', rows: ROWS.filter((r) => r.status?.label === '簽署中'), emptyText: '沒有等待簽署的合約。' },
      { id: 'review', label: '待審核', rows: [], emptyText: '沒有等待審核的合約。送出審核的合約會出現在這裡。' },
    ],
  };
}

const LIST = { label: '列表', href: LIST_DEMO_HREF };

export function demoDetailView(): InfoTemplateProps {
  return {
    mode: 'detail',
    list: LIST,
    breadcrumb: CRUMB,
    crumb: '資訊頁',
    title: '信義路三段 120 號 5 樓',
    owner: '屋主 王小明 · 承租人 林志豪',
    status: { label: '簽署中', tone: 'progress' },
    statusLine: { text: '等承租人簽署。承租人簽完後，換屋主簽。' },
    sections: [
      {
        kind: 'facts',
        id: 'terms',
        title: '租約內容',
        facts: [
          { label: '月租金', value: '25,000 元' },
          { label: '押金', value: '50,000 元（兩個月）' },
          { label: '租期', value: '2027-01-01 到 2027-12-31' },
          { label: '繳租日', value: '每月 5 日' },
        ],
      },
      {
        kind: 'table',
        id: 'signers',
        title: '簽署進度',
        caption: '依簽署順序排列',
        columns: ['簽署人', '身分', '狀態'],
        rows: [
          { key: 'lessee', cells: [{ text: '林志豪' }, { text: '承租人' }, { text: '已寄出簽約信，還沒簽' }] },
          { key: 'lessor', cells: [{ text: '王小明' }, { text: '出租人' }, { text: '等承租人簽完' }] },
        ],
      },
      {
        kind: 'facts',
        id: 'property',
        title: '物件',
        facts: [
          { label: '地址', value: '臺北市大安區信義路三段 120 號 5 樓' },
          { label: '建號', value: '01234-000' },
          { label: '權狀坪數', value: '32.5 坪' },
        ],
        note: '物件資料來自已通過審核的登錄申請。',
      },
    ],
    aside: {
      facts: [
        { label: '合約編號', value: 'C-2026-0012' },
        { label: '合約類型', value: '租賃合約' },
        { label: '執業人員', value: '陳建宏' },
        { label: '建立日期', value: '2026-12-01' },
      ],
      list: {
        title: '相關',
        items: [
          { key: 'property', title: '物件：信義路三段 120 號 5 樓', state: 'done' },
          { key: 'case', title: '案件：王小明的租賃', state: 'current', note: '進行中' },
        ],
      },
    },
    action: { label: '複製為新草稿', href: `${INFO_DEMO_HREF}?mode=guided` },
  };
}

export interface GuidedDraft {
  cycle: string;
  payDay: string;
  start: string;
  note: string;
}

export const EMPTY_GUIDED: GuidedDraft = { cycle: '', payDay: '', start: '', note: '' };

const REQUIRED = '這一項必須填寫';

export function demoGuidedView(draft: GuidedDraft, submitted: boolean, handlers: { onChange: (next: Partial<GuidedDraft>) => void; onSubmit: () => void }): InfoTemplateProps {
  const missing = (value: string) => (submitted && !value ? REQUIRED : undefined);
  return {
    mode: 'guided',
    list: LIST,
    breadcrumb: CRUMB,
    crumb: '資訊頁',
    title: '建立合約',
    owner: '物件 信義路三段 120 號 5 樓',
    progress: { done: 2, total: 4 },
    statusLine: { text: '填完租金與租期，下一步確認內容後送簽。' },
    sections: [
      {
        kind: 'form',
        id: 'rent-terms',
        title: '租金與租期',
        description: '送簽後不能修改。要改內容時，撤回後複製為新草稿。',
        fields: [
          {
            type: 'radio',
            name: 'cycle',
            label: '繳租方式',
            value: draft.cycle || undefined,
            options: [
              { value: 'monthly', label: '月繳' },
              { value: 'quarterly', label: '季繳' },
            ],
            error: missing(draft.cycle),
            onChange: (cycle) => handlers.onChange({ cycle }),
          },
          {
            type: 'select',
            name: 'payDay',
            label: '繳租日',
            placeholder: '請選擇',
            value: draft.payDay || undefined,
            options: ['1', '5', '10', '15'].map((d) => ({ value: d, label: `每月 ${d} 日` })),
            error: missing(draft.payDay),
            onChange: (payDay) => handlers.onChange({ payDay }),
          },
          { type: 'date', name: 'start', label: '起租日', value: draft.start || undefined, error: missing(draft.start), onChange: (start) => handlers.onChange({ start }) },
          { type: 'textarea', name: 'note', label: '備註', hint: '選填，會寫進合約的其他約定事項。', maxLength: 200, value: draft.note, onChange: (note) => handlers.onChange({ note }) },
        ],
        onSubmit: handlers.onSubmit,
      },
    ],
    aside: {
      list: {
        title: '步驟',
        items: [
          { key: 'property', title: '選擇物件', state: 'done' },
          { key: 'kind', title: '合約類型', state: 'done' },
          { key: 'terms', title: '租金與租期', state: 'current' },
          { key: 'confirm', title: '確認並送簽', state: 'todo' },
        ],
      },
      summary: [
        { label: '物件', value: '信義路三段 120 號 5 樓' },
        { label: '合約類型', value: '租賃合約' },
      ],
    },
    action: { label: '下一步', form: 'rent-terms' },
  };
}
