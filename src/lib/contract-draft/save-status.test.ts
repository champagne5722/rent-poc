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

describe('saveStatusText：執業人員的指派（#1282）', () => {
  const text = (state: { kind: 'saved' | 'idle' | 'dirty' | 'saving' } | { kind: 'error'; message: string }, assign: Parameters<typeof saveStatusText>[0]['assign'], emailHeld = false) => saveStatusText({ readOnly: false, state, emailHeld, assign });

  it('指派儲存中、失敗：欄位都已儲存也不寫已儲存', () => {
    expect(text({ kind: 'saved' }, { kind: 'saving' })).toBe('儲存中…');
    expect(text({ kind: 'saved' }, { kind: 'error', message: '所選的人不在候選清單' })).toBe('儲存失敗：所選的人不在候選清單');
  });
  it('只選了一部分（含換執業主體後還沒選完）：說還沒存，不寫已儲存', () => {
    expect(text({ kind: 'saved' }, { kind: 'incomplete' })).toBe('執業人員還沒選完，尚未儲存');
    expect(text({ kind: 'idle' }, { kind: 'incomplete' })).toBe('執業人員還沒選完，尚未儲存');
  });
  it('已存好但重讀失敗：照實說', () => {
    expect(text({ kind: 'saved' }, { kind: 'reread_failed', message: '執業人員已存好，但讀不到最新的內容。請重新讀取' })).toBe('執業人員已存好，但讀不到最新的內容。請重新讀取');
  });
  it('讀回中：照實說，不寫已儲存', () => {
    expect(text({ kind: 'saved' }, { kind: 'loading' })).toBe('正在讀取執業人員的最新內容…');
  });
  it('欄位儲存失敗優先；指派已存好或沒有動作：照舊', () => {
    expect(text({ kind: 'error', message: '網路' }, { kind: 'incomplete' })).toBe('儲存失敗：網路');
    expect(text({ kind: 'saved' }, { kind: 'saved' })).toBe('已儲存');
    expect(text({ kind: 'idle' }, { kind: 'idle' })).toBe('變更會自動儲存');
  });
});
