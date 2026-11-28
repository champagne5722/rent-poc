// 收回登錄申請被拒時，回給呼叫者的固定訊息（MIL-221）。route 與測試共用。
// 兩則都只描述呼叫者自己的資料，不提別的組織、不提個案。

/** 物件已成立，不能收回。 */
export const WITHDRAW_ESTABLISHED_MESSAGE = '物件已成立，不能收回，只能封存';

/** 申請已被案件、合約、委託管理申請或住宅包租申請使用。不寫是哪一種。 */
export const WITHDRAW_IN_USE_MESSAGE = '登錄申請已被使用，不能收回';
