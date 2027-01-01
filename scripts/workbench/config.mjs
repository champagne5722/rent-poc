export const REPO = 'champagne5722/rent-poc';
export const OWNER_ACCOUNT = 'champagne5722';

// 這個專案的名字。追蹤卡沒有專案欄位，標題、說明或完成條件寫到它（或程式庫的名字）才算這個專案的卡。
export const PROJECT = '資產管理系統';
// 讀追蹤卡的機器人名稱。名字裡有專案名的，它的卡全部算這個專案的。
export const BOTS = ['Potato', '資產管理系統 PM'];

export const REGISTER_PATH = 'docs/decisions/register.json';
// 對照表併入 dev 之前先從這個分支讀；併入之後 dev 讀得到，就不再用這一行。
export const REGISTER_FALLBACK_REF = 'origin/claude/issue-1723-register-opus';

// 資料超過這麼久沒更新，頁面自己在最上面標出來。
export const STALE_HOURS = 3;
// 開著的 PR 或分支超過這麼久沒動靜，列進漏接檢查。
export const IDLE_HOURS = 24;
export const INTERNAL_LABEL = 'internal';
// 示範站的入口。頁面上「到示範站看」連到這裡。
export const DEMO_URL = 'https://rent-poc-demo-6ttgtwfzlq-de.a.run.app';
// 壞了的事，主控要在這幾天內修好或寫明原因；過了就留在總覽最上面。
export const FIX_DAYS = 3;
// 「現在的狀況」預設每週寫；超過這幾天，或寫完之後又有事情退回，頁面標出來。
export const NOTE_DAYS = 7;
