// @vitest-environment node
import { App } from 'antd';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PaymentAccount } from '@/lib/payment-accounts/repository';
import PaymentAccountList from './PaymentAccountList';

// 收款帳戶列表的持有人姓名（#1783）：伺服器給空字串代表主辦組織還沒填，畫面必須寫明，不留空白。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/payment-accounts' }));

const account = (over: Partial<PaymentAccount>): PaymentAccount => ({
  id: 'A1',
  name: '退款帳戶',
  holderKind: 'lessor',
  holderPartyId: 'P1',
  holderName: '',
  isCash: false,
  bankCode: '812',
  accountLast4: '0123',
  active: true,
  locked: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const text = (accounts: PaymentAccount[]) => renderToStaticMarkup(createElement(App, null, createElement(PaymentAccountList, { items: accounts }))).replace(/<[^>]+>/g, '|');

describe('收款帳戶列表的持有人姓名', () => {
  it('還沒有姓名：顯示「未填姓名」；有姓名：照顯示', () => {
    expect(text([account({})])).toContain('|未填姓名|');
    const named = text([account({ holderName: '王大明' })]);
    expect(named).toContain('|王大明|');
    expect(named).not.toContain('未填姓名');
  });
});
