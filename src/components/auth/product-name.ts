import { BRAND_NAME } from '@/lib/brand-name';

// 登入頁與公開連結頁共用的產品名稱。獨立成一個沒有畫面相依的檔，舊框架的公開連結頁匯入它時不會一起載入官方元件的樣式。
export const PRODUCT_NAME = BRAND_NAME;
