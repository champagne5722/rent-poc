import { logout } from '@/components/shell/shell-data';
import { NAV_ITEMS } from '@/lib/nav';

/** 應用組合（ReUI 版）左下角使用者選單的動作：通知頁與後台既有的登出，和後台側欄同一個函式（#1222）。 */
export const ACCOUNT = { notificationsHref: NAV_ITEMS.find((item) => item.key === 'notifications')?.href, onLogout: logout };
