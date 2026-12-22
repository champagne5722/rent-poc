// 離開草稿頁的站內連結要不要攔下來提醒（#1282）。純函式，沒有 I/O。
// 只攔一般的左鍵點擊（會在這一頁導向別頁）。按修飾鍵（Cmd、Ctrl、Shift、Alt）或中鍵是要在新分頁或新視窗開，這一頁還在，不攔。

export interface LinkClick {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function shouldGuardLinkClick(click: LinkClick): boolean {
  return click.button === 0 && !click.metaKey && !click.ctrlKey && !click.shiftKey && !click.altKey;
}
