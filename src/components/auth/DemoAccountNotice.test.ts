// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { demoLoginAccountsFor } from '@/lib/demo-seed/login-accounts';
import LoginForm from './LoginForm';

// 登入頁與無組織畫面的示範帳號說明（#1088）。兩種環境各一：示範站列出帳號，正式環境什麼都不出現。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const render = (env: { NODE_ENV?: string; K_SERVICE?: string }, noIdentity: boolean) =>
  renderToStaticMarkup(createElement(LoginForm, { next: '/', noIdentity, demoAccounts: demoLoginAccountsFor(env) }));

describe('示範帳號說明', () => {
  it('示範站的登入頁：說明是示範站、列出帳號、說明到驗證碼頁取碼', () => {
    const html = render({ NODE_ENV: 'production', K_SERVICE: 'rent-poc-demo' }, false);
    expect(html).toContain('這是示範站');
    expect(html).toContain('lin@example.com');
    expect(html).toContain('a.admin@example.com');
    // 畫面不顯示網址（ui.md 使用者定的 UI 規則 1）：用連結文字，網址只在 href
    expect(html).toMatch(/<a[^>]*href="\/demo\/otp"[^>]*>開啟示範驗證碼頁<\/a>/);
    expect(html.replace(/href="[^"]*"/g, '')).not.toContain('/demo/otp');
  });

  it('示範站的無組織畫面：同樣列出帳號', () => {
    const html = render({ NODE_ENV: 'production', K_SERVICE: 'rent-poc-demo' }, true);
    expect(html).toContain('這個帳號還沒有加入任何組織');
    expect(html).toContain('這是示範站');
    expect(html).toContain('b.admin@example.com');
  });

  it('正式環境：登入頁與無組織畫面都不出現示範站說明與帳號', () => {
    for (const noIdentity of [false, true]) {
      const html = render({ NODE_ENV: 'production' }, noIdentity);
      expect(html).not.toContain('這是示範站');
      expect(html).not.toContain('lin@example.com');
      expect(html).not.toContain('a.admin@example.com');
      expect(html).not.toContain('/demo/otp');
    }
  });
});
