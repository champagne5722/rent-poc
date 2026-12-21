/** 所有無效的連結共用同一句：格式錯誤、查無、過期、已作廢、已達下載上限、檔案讀不到。client 端也引用，所以不放在 link.ts（用到 node:crypto）。 */
export const DELIVERY_LINK_INVALID_MESSAGE = '這個連結已失效或不存在。請向包租業者索取新的連結。';
