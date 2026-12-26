// 屋主處理申請：失敗提示放哪裡的判斷（#1538）。純函式，沒有畫面元件。
// 收回與結束的失敗：對應的按鈕還在畫面上時，提示放在按鈕旁邊；按鈕因狀態改變而消失時（例如結束失敗後重讀，狀態已是 ended），
// 提示改放標題下方一直在頁面上的區塊，不能跟著按鈕消失。謄本區塊交上來的提示（送出謄本得到「狀態已改變」）也放在標題下方。
// 標題下方同時只顯示一則，兩處不同時顯示。

export interface FailurePlacementInput {
  withdrawError: string | null;
  /** 收回申請的按鈕目前在畫面上。 */
  withdrawVisible: boolean;
  endError: string | null;
  /** 結束申請的按鈕目前在畫面上。 */
  endVisible: boolean;
  /** 謄本區塊交給畫面頂端的提示。 */
  panelAlert: string | null;
}

export interface FailurePlacements {
  withdrawBeside: string | null;
  endBeside: string | null;
  top: string | null;
}

export function failurePlacements({ withdrawError, withdrawVisible, endError, endVisible, panelAlert }: FailurePlacementInput): FailurePlacements {
  const withdrawTop = withdrawError !== null && !withdrawVisible ? withdrawError : null;
  const endTop = endError !== null && !endVisible ? endError : null;
  return {
    withdrawBeside: withdrawVisible ? withdrawError : null,
    endBeside: endVisible ? endError : null,
    top: panelAlert ?? withdrawTop ?? endTop,
  };
}
