// 危險動作的觸發按鈕樣式：搭配 variant="outline"。
// 不用 destructive 變體：淡紅底上的紅字對比只有 4:1，axe 的 color-contrast 要求 4.5:1（#986）。
// 確認視窗裡的送出按鈕不用這個，仍是 destructive 變體。
export const DANGER_TRIGGER = 'border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive';
