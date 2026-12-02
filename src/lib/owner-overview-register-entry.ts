// 資產總覽「登錄物件」入口的位置（MIL-268、#288）。純函式。
// 沒有物件時入口在空狀態，是畫面唯一的主要按鈕。已有物件時放在頁首右側，用一般按鈕。
// 沒有物件但有委託管理案件時，頁面只留委託管理，沒有登錄入口（屋主可從上方列的「物件」進入）。
// 沒有登錄物件的權限（property.manage）時，兩個位置都沒有入口。

export type RegisterPropertyPlacement = 'empty_state' | 'header' | null;

export function registerPropertyPlacement(input: { rowCount: number; hasMandates: boolean; canRegister: boolean }): RegisterPropertyPlacement {
  if (!input.canRegister) return null;
  if (input.rowCount > 0) return 'header';
  return input.hasMandates ? null : 'empty_state';
}
