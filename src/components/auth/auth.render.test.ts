// @vitest-environment node
import { readFileSync } from 'node:fs';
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
    expect(markup).toContain('租房雲端管理平台');
    expect(markup).toMatch(/aria-level="1"[^>]*>登入</);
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
    expect(markup).toContain('租房雲端管理平台');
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
  });

  it('信件頁：寄件名義沒有時顯示平台預設；沒有資料時說明', () => {
    const rows = [{ id: '1', sentAt: '2026-12-25T01:02:03.000Z', from: null, to: 'a@example.com', kind: 'notice', subject: '測試主旨', text: '內文' }];
    const markup = html(createElement(DemoMailList, { rows }));
    expect(markup).toContain('平台預設');
    expect(markup).toContain('測試主旨');
    expect(markup).toContain('送出測試通知');
    expect(html(createElement(DemoMailList, { rows: [] }))).toContain('還沒有寄出的信');
  });

  it('簡訊頁：列出收件號碼與內文；沒有資料時說明', () => {
    const rows = [{ id: '1', sentAt: '2026-12-25T01:02:03.000Z', to: '0912345678', text: '簡訊內文' }];
    const markup = html(createElement(DemoSmsList, { rows }));
    expect(markup).toContain('0912345678');
    expect(markup).toContain('簡訊內文');
    expect(html(createElement(DemoSmsList, { rows: [] }))).toContain('還沒有收到簡訊');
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
