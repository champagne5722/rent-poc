import { redirect } from 'next/navigation';
import { Unauthenticated } from '../request-context';
import { designSystemAccess } from './load';

// 設計系統展示站的頁面共用（#1132）：伺服器端判斷能不能開。只有平台營運者身分能看；沒登入時導向登入，登入後回到原頁。

/** 不是平台營運者時顯示的原因。 */
export { FORBIDDEN_NOTICE } from './view';

export async function openDesignSystem(path: string): Promise<'ok' | 'forbidden'> {
  try {
    return await designSystemAccess();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(path)}`);
  }
}
