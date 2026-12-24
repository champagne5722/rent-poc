import { describe, expect, it } from 'vitest';
import { formErrors } from '@/components/reui/templates/form-fields';
import { ASSET_REQUIRED, createCaseFormView, createCaseState, type CreateCaseData } from './dialog-state';
import { assetChoices } from './submit';

// 新增案件的組合規則只有一份（#1392）：案件列表的對話框、資產頁的對話框與原型都用它。
// 原型的假資料走同一份的情況在 lib/design-system/prototype-case-create.test.ts。

const CHOICES = assetChoices([
  { id: 'a1', address: '測試路 1 號', verification_status: 'verified' },
  { id: 'a2', address: '測試路 2 號', verification_status: 'pending_verification' },
]);
const loaded = (over: Partial<CreateCaseData> = {}): CreateCaseData => ({ choices: CHOICES, requests: [], assetFacts: null, ...over });
const values = (asset = '', kind = 'lease') => ({ asset, kind, source: '' });

describe('新增案件的組合規則', () => {
  it('還沒選資產：送出鈕可以按，按下後資產欄位顯示「請選資產」（照原型）', () => {
    const view = createCaseFormView(loaded(), values(), { pending: false, notice: null });
    expect(view.canSubmit).toBe(true);
    expect(view.body).toBeNull();
    expect(formErrors(view.groups, view.values)).toEqual({ asset: ASSET_REQUIRED });
  });

  it('資產清單讀取中：選單寫「載入資產中」，不能送出', () => {
    const view = createCaseFormView(loaded({ choices: null }), values(), { pending: false, notice: null });
    expect(view.canSubmit).toBe(false);
    const asset = view.groups[0].rows[0][0];
    expect(asset.kind === 'select' && asset.emptyText).toBe('載入資產中');
  });

  it('選了資產、伺服端的資料還沒回來：寫「正在讀取」，不能送出；讀取失敗時請使用者重試', () => {
    expect(createCaseFormView(loaded(), values('a1'), { pending: false, notice: null })).toMatchObject({ canSubmit: false, notice: { message: '正在讀取這件資產的資料。' } });
    const failed = createCaseFormView(loaded({ assetFacts: { id: 'a1', availableKinds: [], failed: true } }), values('a1'), { pending: false, notice: null });
    expect(failed).toMatchObject({ canSubmit: false, notice: { message: '讀取這件資產的資料失敗。請關閉後再試一次。' } });
  });

  it('讀取中帶 pending（不是錯誤），讀取失敗與其他原因不帶', () => {
    const waiting = createCaseFormView(loaded(), values('a1'), { pending: false, notice: null });
    expect(waiting.notice).toMatchObject({ message: '正在讀取這件資產的資料。', pending: true });
    const failed = createCaseFormView(loaded({ assetFacts: { id: 'a1', availableKinds: [], failed: true } }), values('a1'), { pending: false, notice: null, canRetry: true });
    expect(failed.notice?.pending).toBeUndefined();
    const blocked = createCaseFormView(loaded({ canCreate: false, assetFacts: { id: 'a1', availableKinds: ['lease'] } }), values('a1'), { pending: false, notice: null });
    expect(blocked.notice?.pending).toBeUndefined();
  });

  it('讀取這件資產的資料失敗：有重試鈕的入口寫「重新讀取」，原因不再要使用者關閉重開；原型沒有鈕，照舊請關閉後再試', () => {
    const data = loaded({ assetFacts: { id: 'a1', availableKinds: [], failed: true } });
    const withButton = createCaseFormView(data, values('a1'), { pending: false, notice: null, canRetry: true });
    expect(withButton).toMatchObject({ canSubmit: false, notice: { message: '讀取這件資產的資料失敗。', retryLabel: '重新讀取' } });
    const without = createCaseFormView(data, values('a1'), { pending: false, notice: null });
    expect(without.notice?.retryLabel).toBeUndefined();
    // 讀取中不是錯誤，沒有鈕
    expect(createCaseFormView(loaded(), values('a1'), { pending: false, notice: null, canRetry: true }).notice?.retryLabel).toBeUndefined();
  });

  it('讀到的是另一件資產的資料時不算數', () => {
    const state = createCaseState(loaded({ assetFacts: { id: 'a2', availableKinds: ['lease'] } }), values('a1'));
    expect(state.waitingForKinds).toBe(true);
  });

  it('可以建立：送出這件資產的租賃案件', () => {
    const view = createCaseFormView(loaded({ assetFacts: { id: 'a1', availableKinds: ['lease'] } }), values('a1'), { pending: false, notice: null });
    expect(view.canSubmit).toBe(true);
    expect(view.body).toEqual({ propertyId: 'a1', kind: 'lease', requestId: undefined });
    expect(view.submitLabel).toBe('新增租賃案件');
  });

  it('資產頁的入口（資產已知）：不看選單，未核對的原因由伺服端回', () => {
    const state = createCaseState(loaded({ fixedAsset: { id: 'a2', title: '測試路 2 號' }, assetFacts: { id: 'a2', availableKinds: ['lease'] } }), values());
    expect(state.targetId).toBe('a2');
    expect(state.preBlocked).toBeNull();
    expect(state.body).toEqual({ propertyId: 'a2', kind: 'lease', requestId: undefined });
  });

  it('唯讀成員：寫出權限不足，不能送出', () => {
    const view = createCaseFormView(loaded({ canCreate: false, assetFacts: { id: 'a1', availableKinds: ['lease'] } }), values('a1'), { pending: false, notice: null });
    expect(view.canSubmit).toBe(false);
    expect(view.notice?.message).toContain('唯讀');
  });
});
