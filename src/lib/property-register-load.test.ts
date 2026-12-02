import { beforeEach, describe, expect, it, vi } from 'vitest';

// 登錄物件的權限判斷（#273、#288）：admin、staff 能登錄，viewer 只有 property.read，不能。
// 權限矩陣本身在 access 模組測試。這裡模擬同一份角色分配，確認頁面問的動作是 property.manage。

const state = vi.hoisted(() => ({ role: 'admin', asked: [] as string[], kind: 'org' }));

vi.mock('./current-request-context', () => ({ requestContext: async () => ({ kind: state.kind }) }));
vi.mock('./request-context', () => ({ toDbContext: () => ({}) }));
vi.mock('./pg/database', () => ({ withTx: async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('./authorize', async () => {
  const { Forbidden } = await import('./authorize/forbidden');
  const grants: Record<string, string[]> = { 'property.read': ['admin', 'staff', 'viewer'], 'property.manage': ['admin', 'staff'] };
  const allowed = (action: string) => (grants[action] ?? []).includes(state.role);
  return {
    Forbidden,
    bindAccessContext: () => undefined,
    authorize: async (_tx: unknown, action: string) => {
      state.asked.push(action);
      if (!allowed(action)) throw new Forbidden('role_not_allowed', action as never, { type: 'org' });
    },
    checkAccess: async (_tx: unknown, action: string) => {
      state.asked.push(action);
      return { allowed: allowed(action) };
    },
  };
});

import { loadCanRegisterProperty, loadPropertyRegisterAccess } from './property-register-load';

beforeEach(() => {
  state.asked = [];
  state.kind = 'org';
});

describe('/properties/new 的權限判斷', () => {
  it.each([
    ['admin', 'ok'],
    ['staff', 'ok'],
    ['viewer', 'forbidden'],
  ] as const)('%s：%s', async (role, kind) => {
    state.role = role;
    expect(await loadPropertyRegisterAccess()).toEqual({ kind });
    expect(state.asked).toEqual(['property.manage']);
  });

  it('不是組織身分：forbidden', async () => {
    state.kind = 'public';
    expect(await loadPropertyRegisterAccess()).toEqual({ kind: 'forbidden' });
  });
});

describe('入口的權限判斷（資產總覽）', () => {
  it.each([
    ['admin', true],
    ['staff', true],
    ['viewer', false],
  ] as const)('%s：%s', async (role, expected) => {
    state.role = role;
    expect(await loadCanRegisterProperty()).toBe(expected);
    expect(state.asked).toEqual(['property.manage']);
  });

  it('不是組織身分：false', async () => {
    state.kind = 'public';
    expect(await loadCanRegisterProperty()).toBe(false);
  });
});
