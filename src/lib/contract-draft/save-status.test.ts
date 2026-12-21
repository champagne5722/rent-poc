import { describe, expect, it } from 'vitest';
import { saveStatusText } from './save-status';

// 儲存狀態的文字（#1281）：承租人 Email 格式不對時沒有存進去，狀態不得寫成全部已儲存。

describe('saveStatusText', () => {
  it('草稿以外：沒有狀態', () => {
    expect(saveStatusText({ readOnly: true, state: { kind: 'idle' }, emailHeld: false })).toBeNull();
  });
  it('一般情形照舊', () => {
    expect(saveStatusText({ readOnly: false, state: { kind: 'saved' }, emailHeld: false })).toBe('已儲存');
    expect(saveStatusText({ readOnly: false, state: { kind: 'saving' }, emailHeld: false })).toBe('儲存中…');
    expect(saveStatusText({ readOnly: false, state: { kind: 'idle' }, emailHeld: false })).toBe('變更會自動儲存');
    expect(saveStatusText({ readOnly: false, state: { kind: 'error', message: '網路' }, emailHeld: false })).toBe('儲存失敗：網路');
  });
  it('Email 格式不對：寫明草稿目前沒有承租人 Email，不寫已儲存', () => {
    for (const kind of ['saved', 'idle', 'dirty'] as const) {
      const text = saveStatusText({ readOnly: false, state: { kind }, emailHeld: true })!;
      expect(text).toBe('承租人 Email 的格式不對，草稿目前沒有承租人 Email');
    }
  });
  it('儲存中與失敗仍照實顯示', () => {
    expect(saveStatusText({ readOnly: false, state: { kind: 'saving' }, emailHeld: true })).toBe('儲存中…');
    expect(saveStatusText({ readOnly: false, state: { kind: 'error', message: 'x' }, emailHeld: true })).toBe('儲存失敗：x');
  });
});
