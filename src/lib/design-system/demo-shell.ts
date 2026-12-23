import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import type { ShellTemplateProps } from '@/components/reui/templates/ShellTemplate';
import { adminMenuFor } from '@/lib/nav';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_GROUP_LABEL, NAV_LABEL } from '@/lib/nav/labels';
import { statusPresentation } from '@/lib/status-presentation';
import type { DemoState } from './demo-state';

// 應用組合「外框」的示範資料（#1132）：租賃管理業者開一件案件的樣子。選單取自後台真正的選單（adminMenuFor），不另抄一份。
// 固定的示範內容，不讀資料庫。外觀在 ShellTemplate 與 ShellPreview。

export const SHELL_COMPOSITION_HREF = `${DESIGN_SYSTEM_HREF}/compositions/shell`;

/** 應用組合各頁的頁首：設計系統 › 應用組合 › 這一頁。 */
export const COMPOSITION_CRUMB = { label: NAV_LABEL.designSystem, href: DESIGN_SYSTEM_HREF, trail: [{ label: '應用組合', href: `${DESIGN_SYSTEM_HREF}#single-compositions` }] };

const STATE_TEXT: Record<DemoState, string> = {
  loading: '案件載入中',
  error: '案件讀取失敗。請重新整理，仍然讀不到時請聯絡管理員。',
  empty: '這件案件還沒有合約。建立合約後，租金與租期會寫進案件。',
};

export function demoShellView(state?: DemoState): ShellTemplateProps {
  const preview = (id: string, title: string, collapsed: boolean): ShellPreviewData => ({
    id,
    title,
    description: state ? `${title}時的外框：側欄、頁首、內容區與右欄。${STATE_TEXT[state]}` : `${title}時的外框：側欄、頁首、內容區與右欄。`,
    collapsed,
    org: '安心租賃管理',
    menu: adminMenuFor('practice'),
    settingsLabel: NAV_GROUP_LABEL.settings,
    selected: 'cases',
    list: NAV_LABEL.cases,
    record: '王小明的租賃',
    action: { label: '建立合約', disabled: state === 'loading' || state === 'error' },
    owner: '屋主 王小明 · 承租人 林志豪',
    status: statusPresentation('case', 'active'),
    section: {
      title: '合約內容',
      facts: [
        { label: '月租金', value: '25,000 元' },
        { label: '押金', value: '50,000 元' },
        { label: '起租日', value: '2027-01-01' },
        { label: '到期日', value: '2027-12-31' },
      ],
    },
    aside: {
      title: '屬性',
      facts: [
        { label: '物件', value: '信義路三段 120 號 5 樓' },
        { label: '合約類型', value: '租賃合約' },
        { label: '執業人員', value: '陳建宏' },
        { label: '建立日期', value: '2026-12-01' },
      ],
    },
    state,
    stateText: state && STATE_TEXT[state],
    user: { name: '陳建宏', org: '安心租賃管理' },
  });
  return { title: '外框', crumb: COMPOSITION_CRUMB, previews: [preview('expanded', '側欄展開', false), preview('collapsed', '側欄收合', true)] };
}
