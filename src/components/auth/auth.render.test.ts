// @vitest-environment node
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import DemoMailList from '@/components/demo/DemoMailList';
import DemoOtpList from '@/components/demo/DemoOtpList';
import DemoSmsList from '@/components/demo/DemoSmsList';
import { AuthPanelSkeleton } from './AuthPanel';
import LoginForm from './LoginForm';
import SimpleHome from './SimpleHome';

// 登入頁、第一次登入、登入後的簡單落點頁與示範站三頁（#1520）：官方元件的簡單版。
// 這裡驗結構：欄位有標籤、骨架標示載入中、頁面不引用舊框架；輸入與送出的規則在 auth-logic.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

describe('登入頁', () => {
  const markup = html(createElement(LoginForm, { next: '/', noIdentity: false }));

  it('email 欄位有一直看得到的標籤，標籤連到輸入框', () => {
    expect(markup).toMatch(/<label[^>]*for="login-email"[^>]*>email<\/label>/);
    expect(markup).toMatch(/<input[^>]*id="login-email"/);
    expect(markup).toContain('aria-required="true"');
    expect(markup).toContain('寄送驗證碼');
  });

  it('頁面標題是登入，產品名稱在卡片上方，說明沿用原句', () => {
    expect(markup).toContain('不動產資產管理平台');
    expect(markup).toMatch(/<h1[^>]*>登入<\/h1>/);
    expect(markup).toContain('輸入 email，我們會寄 6 碼驗證碼給你。');
  });

  it('根節點帶 data-official，套官方設定', () => {
    expect(markup).toContain('data-official');
  });

  it('第一次登入：先選身分，登出的動作用官方按鈕', () => {
    const first = html(createElement(LoginForm, { next: '/', noIdentity: true }));
    expect(first).toContain('我是屋主');
    expect(first).toContain('我是經理人');
    expect(first).toContain('登出並改用其他 email');
    expect(first).not.toContain('ant-');
  });
});

describe('載入中的骨架', () => {
  it('標示載入中，用同一個外框', () => {
    const markup = html(createElement(AuthPanelSkeleton));
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain('aria-label="載入中"');
    expect(markup).toContain('不動產資產管理平台');
    // 載入中不用 live region 播報（frontend-guidance A9）
    expect(markup).toContain('role="progressbar"');
    expect(markup).not.toContain('role="status"');
  });
});

describe('登入後的簡單落點頁', () => {
  const operator = { kind: 'operator' as const, label: '平台營運者' };
  const owner = { kind: 'owner' as const, label: '王小明的屋主組織', orgId: 'o1' };

  it('顯示目前的登入身分與登出；只有一種身分時沒有切換', () => {
    const markup = html(createElement(SimpleHome, { identities: { current: operator, options: [operator] } }));
    expect(markup).toContain('首頁');
    expect(markup).toContain('目前的登入身分');
    expect(markup).toContain('平台營運者');
    expect(markup).toContain('登出');
    expect(markup).not.toContain('切換身分');
    // 頁面標題是原生 h1（frontend-guidance H1）
    expect(markup).toMatch(/<h1[^>]*>首頁<\/h1>/);
    expect(markup).toContain('目前只能登出。');
  });

  it('有兩種以上身分時能切換身分', () => {
    const markup = html(createElement(SimpleHome, { identities: { current: operator, options: [owner, operator] } }));
    expect(markup).toMatch(/<label[^>]*>切換身分<\/label>/);
    expect(markup).toContain('目前只能切換身分或登出。');
    expect(markup).toContain('role="combobox"');
  });
});

describe('示範站三頁', () => {
  it('驗證碼頁：表格列出時間、收件人、種類、驗證碼；沒有資料時說明', () => {
    const rows = [{ id: '1', sentAt: '2026-12-25T01:02:03.000Z', to: 'lin@example.com', kind: 'otp', code: '123456' }];
    const markup = html(createElement(DemoOtpList, { rows }));
    expect(markup).toContain('最近的驗證碼');
    expect(markup).toContain('lin@example.com');
    expect(markup).toContain('123456');
    expect(html(createElement(DemoOtpList, { rows: [] }))).toContain('還沒有寄出任何信');
    // 表格有名稱，欄位標題有 scope（frontend-guidance A13）
    expect(markup).toContain('aria-label="最近的驗證碼"');
    expect(markup.match(/<th[^>]*scope="col"/g)).toHaveLength(4);
  });

  it('信件頁：寄件名義沒有時顯示平台預設；沒有資料時說明', () => {
    const rows = [{ id: '1', sentAt: '2026-12-25T01:02:03.000Z', from: null, to: 'a@example.com', kind: 'notice', subject: '測試主旨', text: '內文' }];
    const markup = html(createElement(DemoMailList, { rows }));
    expect(markup).toContain('平台預設');
    expect(markup).toContain('測試主旨');
    expect(markup).toContain('送出測試通知');
    expect(html(createElement(DemoMailList, { rows: [] }))).toContain('還沒有寄出的信');
    expect(markup).toContain('aria-label="寄件紀錄"');
    expect(markup.match(/<th[^>]*scope="col"/g)).toHaveLength(5);
  });

  it('簡訊頁：列出收件號碼與內文；沒有資料時說明', () => {
    const rows = [{ id: '1', sentAt: '2026-12-25T01:02:03.000Z', to: '0912345678', text: '簡訊內文' }];
    const markup = html(createElement(DemoSmsList, { rows }));
    expect(markup).toContain('0912345678');
    expect(markup).toContain('簡訊內文');
    expect(html(createElement(DemoSmsList, { rows: [] }))).toContain('還沒有收到簡訊');
    expect(markup).toContain('aria-label="簡訊紀錄"');
    expect(markup.match(/<th[^>]*scope="col"/g)).toHaveLength(3);
  });
});

describe('畫面檔不引用舊框架', () => {
  const root = path.resolve(__dirname, '../../..');
  const files = [
    'src/app/login/page.tsx',
    'src/app/login/loading.tsx',
    'src/app/home/page.tsx',
    'src/app/demo/otp/page.tsx',
    'src/app/demo/mail/page.tsx',
    'src/app/demo/sms/page.tsx',
    'src/components/auth/AuthPanel.tsx',
    'src/components/auth/AuthField.tsx',
    'src/components/auth/LoginForm.tsx',
    'src/components/auth/OnboardingForm.tsx',
    'src/components/auth/DemoAccountNotice.tsx',
    'src/components/auth/LogoutAction.tsx',
    'src/components/auth/SimpleHome.tsx',
    'src/components/demo/DemoFrame.tsx',
    'src/components/demo/DemoOtpList.tsx',
    'src/components/demo/DemoMailList.tsx',
    'src/components/demo/DemoSmsList.tsx',
  ];

  it.each(files)('%s 不匯入 antd、@ant-design/* 與舊的自製基礎元件目錄', (file) => {
    const source = readFileSync(path.join(root, file), 'utf8');
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      expect(spec, `${file} 匯入 ${spec}`).not.toMatch(/^(antd|@ant-design\/|dayjs\/plugin\/antd)/);
      expect(spec, `${file} 匯入 ${spec}`).not.toMatch(/components\/reui\/ui\//);
    }
  });
});

// 簽署人的三個公開連結頁（#1537）：從頁面檔出發，沿著 import 一路讀到的畫面檔，都不得引用舊框架與舊樣式檔。
// 只走 src/app 與 src/components 的畫面檔：規則層（src/lib）不是畫面。兩個停點：
// - src/components/reui/ReuiRoot.tsx：官方根容器，全站共用，它提供 Tooltip 的 Provider 而匯入舊的 reui/ui/tooltip（登入頁也一樣），不在這一票的範圍；
// - src/components/reui/official/ui/：官方工具安裝的元件，不得手改，由 scripts/ui/official-components.mjs 的雜湊守住。
function describeIndirectImports(title: string, pages: string[], expectedFiles: string[], goneFiles: string[]) {
describe(title, () => {
  const root = path.resolve(__dirname, '../../..');
  const STOPS = ['src/components/reui/ReuiRoot.tsx'];
  const exists = (file: string) => existsSync(path.join(root, file)) && statSync(path.join(root, file)).isFile();

  function resolveImport(from: string, spec: string): string | null {
    const base = targetPath(from, spec);
    if (base === null) return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, base]) if (exists(candidate)) return candidate;
    return null;
  }

  /** import 位置換成相對於 repo 根目錄的路徑（不要求檔案存在，也不補副檔名）。套件名稱回傳 null。 */
  function targetPath(from: string, spec: string): string | null {
    if (spec.startsWith('@/')) return `src/${spec.slice(2)}`;
    if (spec.startsWith('.')) return path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    return null;
  }

  /** 舊框架（套件）、舊的自製基礎元件（reui/ui、components/page）與舊的樣式檔（*.module.css）。看解析後的路徑，不看 import 寫的字串。 */
  function isForbiddenImport(from: string, spec: string): boolean {
    if (/^(antd|@ant-design\/|dayjs\/plugin\/antd)/.test(spec)) return true;
    const target = targetPath(from, spec);
    if (target === null) return false;
    return target.startsWith('src/components/reui/ui/') || target.startsWith('src/components/page/') || target.endsWith('.module.css');
  }

  /** 從頁面檔出發能讀到的畫面檔，和每個檔案寫出的 import 位置。 */
  function reach(): Map<string, string[]> {
    const seen = new Map<string, string[]>();
    const queue = [...pages];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (seen.has(file)) continue;
      const source = readFileSync(path.join(root, file), 'utf8');
      const specs = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
      seen.set(file, specs);
      for (const spec of specs) {
        const target = resolveImport(file, spec);
        if (!target || STOPS.includes(target)) continue;
        if (!/^src\/(app|components)\//.test(target) || target.startsWith('src/components/reui/official/ui/')) continue;
        if (/\.(ts|tsx)$/.test(target)) queue.push(target);
      }
    }
    return seen;
  }

  const files = reach();

  it('讀得到這些頁用到的畫面檔（守門測試本身沒有走空）', () => {
    for (const expected of expectedFiles) {
      expect([...files.keys()], expected).toContain(expected);
    }
  });

  it('沒有人引用 antd、@ant-design/*、舊的自製基礎元件（reui/ui、components/page）與舊的樣式檔（*.module.css）', () => {
    const offenders: string[] = [];
    for (const [file, specs] of files) {
      for (const spec of specs) if (isForbiddenImport(file, spec)) offenders.push(`${file} 匯入 ${spec}`);
    }
    expect(offenders).toEqual([]);
  });

  // 比對的是解析後的檔案路徑，不是 import 寫的字串：../reui/ui/tooltip 與 ../page/PageHeader 這種相對路徑也抓得到。
  // 下面的樣本是「會被擋下」的寫法：把守門寫回比對字串，這一條就會失敗。
  it('守門抓得到相對路徑與別名：每一種舊框架、舊基礎元件與舊樣式的寫法都被擋下', () => {
    const from = 'src/components/proxy-confirm/ProxyConfirmScreen.tsx';
    const bad = ['antd', 'antd/es/button', '@ant-design/icons', 'dayjs/plugin/antd', '@/components/reui/ui/button', '../reui/ui/tooltip', '../../components/reui/ui/tooltip', '../page/PageHeader', '@/components/page/PageHeader', './ProxyConfirmScreen.module.css', '../paper-confirm/ConfirmScreen.module.css'];
    for (const spec of bad) expect(isForbiddenImport(from, spec), spec).toBe(true);
  });

  it('守門不誤擋官方元件與共用畫面檔', () => {
    const from = 'src/components/proxy-confirm/ProxyConfirmScreen.tsx';
    const ok = ['react', '@/components/reui/official/ui/button', '../reui/official/ui/button', '@/components/public-confirm/OfficialScreens', '../public-confirm/OfficialScreens', './texts', '@/components/auth/BusyIcon', '@/components/reui/ReuiRoot'];
    for (const spec of ok) expect(isForbiddenImport(from, spec), spec).toBe(false);
  });

  it('舊檔已刪：沒有人能再引用', () => {
    for (const gone of goneFiles) {
      expect(exists(gone), gone).toBe(false);
    }
  });
});
}

describeIndirectImports(
  '三個公開連結頁不引用舊框架（含間接引用）',
  ['src/app/confirm/[code]/page.tsx', 'src/app/proxy-confirm/[code]/page.tsx', 'src/app/sublease-consent/[code]/page.tsx'],
  ['src/components/paper-confirm/OfficialConfirmScreen.tsx', 'src/components/proxy-confirm/ProxyConfirmScreen.tsx', 'src/components/proxy-confirm/ProxyContactFields.tsx', 'src/components/sublease-consent-link/ConsentLinkScreen.tsx', 'src/components/public-confirm/OfficialScreens.tsx'],
  ['src/components/paper-confirm/ConfirmScreen.tsx', 'src/components/paper-confirm/ConfirmScreen.module.css', 'src/components/proxy-confirm/ProxyConfirmScreen.module.css', 'src/components/public-confirm/PublicScreens.tsx', 'src/components/public-confirm/PublicScreens.module.css'],
);

// 屋主的申請連結頁（#1538）：同樣的檢查。後台要刪的舊頁還在用舊元件（OwnerRequestFlow 等），它們不在這條線上：新畫面只經 flow/ 的 hook 與 src/lib 共用邏輯。
describeIndirectImports(
  '屋主的申請連結頁不引用舊框架（含間接引用）',
  ['src/app/request/[code]/page.tsx'],
  [
    'src/components/mandate-requests/official/OwnerLinkPage.tsx',
    'src/components/mandate-requests/official/OwnerRequestScreen.tsx',
    'src/components/mandate-requests/official/PrincipalNoticePanel.tsx',
    'src/components/mandate-requests/official/TranscriptPanel.tsx',
    'src/components/mandate-requests/flow/useOwnerRequestFlow.ts',
    'src/components/mandate-requests/flow/usePrincipalNotice.ts',
    'src/components/mandate-requests/flow/useOwnerTranscript.ts',
    'src/components/public-confirm/OfficialScreens.tsx',
    'src/components/auth/LogoutAction.tsx',
  ],
  ['src/components/mandate-requests/RequestLinkPage.tsx', 'src/components/mandate-requests/RequestLinkPage.module.css'],
);
