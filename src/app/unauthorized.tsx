'use client';

import { redirect, usePathname } from 'next/navigation';

/**
 * 頁面丟出 Unauthenticated（沒有登入，或讀到一半資格消失）而沒有自己處理時，Next 用這個檔取代那一頁：導向登入頁，登入後回到原本的頁面（議題 #1789）。
 * 角色被改掉的人仍然登入著，登入頁會直接把他送回原本的頁面，用新的角色重新載入。
 * 是 client component，因為 Next 把它放進每一頁的內容裡，只有真的被拒絕時才執行。
 */
export default function Unauthorized(): never {
  const pathname = usePathname();
  redirect(pathname === '/' ? '/login' : `/login?next=${encodeURIComponent(pathname)}`);
}
