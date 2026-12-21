// 草稿頁儲存狀態的文字（#1281）。承租人 Email 格式不對時沒有存進去（draftPayload 不送這一欄），
// 其他欄位照存，所以狀態不得寫成全部已儲存。

/** 和 components/contract-draft/draft-saver 的 SaveState 同形。 */
export type SaveState = { kind: 'idle' } | { kind: 'dirty' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

const HELD_TEXT = '其他變更已儲存，承租人 Email 還沒儲存';

export function saveStatusText({ readOnly, state, emailHeld }: { readOnly: boolean; state: SaveState; emailHeld: boolean }): string | null {
  if (readOnly) return null;
  switch (state.kind) {
    case 'saving':
      return '儲存中…';
    case 'error':
      return `儲存失敗：${state.message}`;
    case 'saved':
    case 'dirty':
    case 'idle':
      if (emailHeld) return state.kind === 'dirty' ? '變更還沒儲存，承租人 Email 還沒儲存' : HELD_TEXT;
      return state.kind === 'saved' ? '已儲存' : state.kind === 'dirty' ? '還沒儲存' : '變更會自動儲存';
  }
}

/** 按「儲存並回到文件頁」時，承租人 Email 還沒存就不離開，也不靜默丟掉它。 */
export function leaveBlockedMessage(emailHeld: boolean): string | null {
  return emailHeld ? '承租人 Email 的格式不對，還沒儲存。請改正，或清空後再離開。' : null;
}
