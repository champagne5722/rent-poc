import { describe, expect, it } from 'vitest';
import { proxyAccountEmail } from '../auth/reserved-email';
import { isMailableOwnerEmail } from './recipient';

// 屋主的帳號有沒有可寄的 email（MIL-259）。MIL-258 的代辦帳號是保留網域，也在這裡判斷。
describe('isMailableOwnerEmail', () => {
  it.each(['owner@example.com', ' Owner@Example.COM ', 'a.b+c@sub.example.tw'])('可寄：%s', (email) => {
    expect(isMailableOwnerEmail(email)).toBe(true);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['空字串', ''],
    ['只有空白', '   '],
    ['沒有 @', 'owner.example.com'],
    ['兩個收件人', 'a@example.com,b@example.com'],
    ['保留網域 .invalid', 'agent-owner@proxy.invalid'],
    ['網域本身是 invalid', 'agent-owner@invalid'],
    ['保留網域大小寫與結尾的點', 'agent-owner@Proxy.INVALID.'],
  ])('沒有可寄的 email：%s', (_name, email) => {
    expect(isMailableOwnerEmail(email)).toBe(false);
  });

  it('網域只是含有 invalid 字樣，不算保留網域', () => {
    expect(isMailableOwnerEmail('owner@invalidation.example.com')).toBe(true);
  });

  it('代辦帳號（MIL-258）：平台產生的 owner-<ulid>@proxy.invalid 沒有可寄的 email，改走系統外的書面通知', () => {
    expect(isMailableOwnerEmail(proxyAccountEmail('01ARZ3NDEKTSV4RRFFQ69G5FAV'))).toBe(false);
    expect(isMailableOwnerEmail(` ${proxyAccountEmail('01ARZ3NDEKTSV4RRFFQ69G5FAV')} `)).toBe(false);
  });
});
