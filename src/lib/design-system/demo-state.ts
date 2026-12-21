// 應用組合示範頁的狀態（#1132）：網址參數 state 切到載入中、錯誤、空。只有展示站的示範頁讀它，其他後台頁面不讀。

export const DEMO_STATES = ['loading', 'error', 'empty'] as const;
export type DemoState = (typeof DEMO_STATES)[number];

/** 不認得的值（含重複的參數）當成平常的畫面。 */
export const demoStateOf = (param: string | string[] | undefined): DemoState | undefined => DEMO_STATES.find((s) => s === param);
