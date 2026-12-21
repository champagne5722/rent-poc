import { describe, expect, it } from 'vitest';
import { tenantEmailCorrectedNotice, tenantEmailReadback } from './tenant-email-readback';

// 存檔後重讀（#1281）：後端把承租人 Email 換成案件更正後的值時，畫面要跟著換並說明。

describe('tenantEmailReadback', () => {
  it('讀回的值和送出的相同：不動', () => {
    expect(tenantEmailReadback({ sent: 'a@x.com', readback: 'a@x.com', current: 'a@x.com' })).toBeNull();
  });
  it('讀回不同、使用者沒再改：換成讀回的值，並說明去哪裡改', () => {
    expect(tenantEmailReadback({ sent: 'old@x.com', readback: 'fixed@x.com', current: 'old@x.com' })).toBe('fixed@x.com');
    expect(tenantEmailCorrectedNotice('fixed@x.com')).toContain('fixed@x.com');
    expect(tenantEmailCorrectedNotice('fixed@x.com')).toContain('案件成員');
  });
  it('送出的是空白（格式不對沒存）：不當成後端換過的值', () => {
    expect(tenantEmailReadback({ sent: '', readback: '', current: 'chen a@x.com' })).toBeNull();
    expect(tenantEmailReadback({ sent: '', readback: 'fixed@x.com', current: '' })).toBeNull();
  });
  it('讀回不同但使用者已經又改了：不蓋掉使用者正在輸入的', () => {
    expect(tenantEmailReadback({ sent: 'old@x.com', readback: 'fixed@x.com', current: 'old2@x.com' })).toBeNull();
  });
  it('讀不到或沒有 Email：不動', () => {
    expect(tenantEmailReadback({ sent: 'a@x.com', readback: undefined, current: 'a@x.com' })).toBeNull();
    expect(tenantEmailReadback({ sent: 'a@x.com', readback: '', current: 'a@x.com' })).toBeNull();
  });
});
