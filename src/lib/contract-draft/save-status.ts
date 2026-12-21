import type { SaveState } from '../../components/contract-draft/draft-saver';

// 草稿頁儲存狀態的文字（#1281）。承租人 Email 格式不對時，存檔把這一欄存成空白（draftPayload），其他欄位照存，
// 所以狀態不得寫成「已儲存」，要說草稿目前沒有承租人 Email。

const HELD_TEXT = '承租人 Email 的格式不對，草稿目前沒有承租人 Email';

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
      if (emailHeld) return HELD_TEXT;
      return state.kind === 'saved' ? '已儲存' : state.kind === 'dirty' ? '還沒儲存' : '變更會自動儲存';
  }
}
