import { getMailer } from '../mailer';
import { clientSource } from './client-source';
import type { LoginDeps } from './login-flow';
import { resolveAuthSecret } from './crypto';

/** route 用的組合點：時間、金鑰、寄信、環境變數與請求來源都在這裡取，login-flow 本身不讀全域。 */
export function loginDeps(request: Request): LoginDeps {
  const secret = resolveAuthSecret(process.env);
  return { now: new Date(), secret, mailer: getMailer(), env: process.env, source: clientSource(request.headers.get('x-forwarded-for'), secret) };
}
