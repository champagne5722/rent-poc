import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { contextInitializers } from '../baseline/session';
import { must } from '../helpers/business';
import { visit } from '../helpers/ui';
import { authHeadersFor, basicAuthHeader, installOriginAuth, quickSign } from '../../scripts/ci/demo-acceptance-core.mjs';
import { addOriginHeaders, cachedReader, DEMO_SIGN_TIMEOUT_MS, demoVersionOf, signLinkOutcome } from '../../scripts/ci/demo-walkthrough-core.mjs';
import type { WalkTarget } from './target';

// 示範站對象（#1278 示範站那一段）。只由 .github/workflows/demo-walkthrough.yml 在 demo 分支啟動；開發機不對示範站發請求。
// 與 local 的差異：
// 1. 第一層保護（Basic Auth）：驗證用密碼只從環境變數 DEMO_VERIFY_PASSWORD 讀，只在記憶體，不印出、不寫檔。標頭只給示範站的網址（同 scheme、host、port）：
//    - 瀏覽器的請求經 context.route 補（installOriginAuth；不用 httpCredentials：Playwright 1.65 設了它之後任何導覽都卡到逾時）。
//    - page.request（signIn 取 /demo/otp、helper 打 API）不經 context.route，經 addOriginHeaders 補在 context.request 上（page.request 是同一個物件）。
//    之後仍走 email 驗證碼（/demo/otp），和 local 相同。
// 2. 簽署：點點簽沙盒。屋主自租在畫面上按「取得〈姓名〉的簽署連結」，從頁面自己的請求取得連結，再替那位簽署人 Quick Sign，等網站收到完成通知。
//    五種業務走查（completeContract）照舊直接打取得連結的 API。簽署連結只在記憶體，不印出、不進摘要（畫面也不顯示連結）。
// 3. 版本：讀 Cloud Run 服務的映像標籤（gcloud，部署用 service account），只記 commit 前 9 碼。60 秒內重用上一次的值，單次最多 15 秒，不拖慢走查。
// 附件二與不動產說明書的簽署連結取得方式還沒有範例（部署後驗收只做契約書），completeDocument 先明確失敗，不假裝通過（包租與轉租不在這一段）。

const run = promisify(execFile);
/** 簽完一位之後等網站輪到下一位：前 4 分鐘每 5 秒看一次，之後每 15 秒（點點簽的通知會延遲，docs/dottedsign-integration.md）。 */
const pollInterval = (elapsedMs: number) => (elapsedMs > 4 * 60_000 ? 15_000 : 5_000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SIGN_LINK_BUTTON = /^取得.+的簽署連結$/;

export function demoTarget(): WalkTarget {
  const origin = (process.env.BASE_URL ?? '').replace(/\/$/, '');
  const config = { origin, user: process.env.DEMO_VERIFY_USER ?? 'verify', password: process.env.DEMO_VERIFY_PASSWORD ?? '' };
  if (!origin || !config.password) throw new Error('示範站走查需要 BASE_URL 與 DEMO_VERIFY_PASSWORD');
  const headers = (url: string): Record<string, string> => authHeadersFor(new URL(url, origin).href, config) as Record<string, string>;
  contextInitializers.push(async (context) => {
    await installOriginAuth(context, config);
    addOriginHeaders(context.request, headers);
    // 「取得簽署連結」把連結複製到剪貼簿：允許示範站寫剪貼簿，畫面的回饋才是「已複製」。連結本身從頁面的請求取得
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  });

  // 讀版本：60 秒內重用上一次的值（cachedReader），版本改變最多晚 60 秒才看得到
  const readVersion = cachedReader(async () => {
    const { DEMO_SERVICE: service, DEMO_REGION: region, DEMO_PROJECT: project } = process.env;
    if (!service || !region || !project) return '讀不到（沒有設定 DEMO_SERVICE、DEMO_REGION、DEMO_PROJECT）';
    // 輸出含專案 ID 與映像路徑，只在記憶體解析，不印出；錯誤訊息也不印出（cachedReader 把例外記成「讀不到」）
    const { stdout } = await run('gcloud', ['run', 'services', 'describe', service, '--region', region, '--project', project, '--format=json'], { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
    return demoVersionOf(JSON.parse(stdout));
  });

  return {
    name: 'demo',
    signingGap: '點點簽沙盒簽署（Quick Sign 代替簽署人操作點點簽的畫面）',
    // 示範站會寄交付信：預期是「已寄出」，能做的是重寄
    consentDelivery: { status: '已寄出', action: '重寄' },
    // 密碼、帳密組合與完整的標頭值；redact 另外遮掉每一項的 base64
    secrets: [config.password, `${config.user}:${config.password}`, basicAuthHeader(config.user, config.password)],
    async completeContract(page: Page, contractId: string) {
      const started = Date.now();
      const signed = new Set<string>();
      for (;;) {
        const status = await page.request.get(`/api/contracts/${contractId}`);
        if (((await status.json().catch(() => null)) as { data?: { status?: string } } | null)?.data?.status === 'completed') return;
        if (Date.now() - started > DEMO_SIGN_TIMEOUT_MS) throw new Error(`逾時：等了 ${DEMO_SIGN_TIMEOUT_MS / 1000} 秒，網站還沒收到完成通知（已簽 ${signed.size} 位）`);
        const link = await page.request.get(`/api/contracts/${contractId}/sign-link`);
        if (link.status() === 200) {
          const data = ((await link.json()) as { data?: { role?: string; email?: string; sign_link?: string } }).data ?? {};
          const key = `${data.role}:${String(data.email).toLowerCase()}`;
          if (!signed.has(key)) {
            await quickSign(String(data.sign_link)); // 錯誤訊息不含連結
            signed.add(key);
          }
        }
        await sleep(pollInterval(Date.now() - started));
      }
    },
    async signContractOnScreen(page, contractId, note) {
      const started = Date.now();
      const signed = new Set<string>();
      /** 最後一次取不到連結的原因，逾時的訊息帶出來 */
      let lastRetry = '';
      let lastFeedback = '';
      const buttons = () => page.getByRole('button', { name: SIGN_LINK_BUTTON });
      for (;;) {
        const contract = await must<{ data: { status: string } }>(page, '讀合約', 'GET', `/api/contracts/${contractId}`);
        if (contract.data.status === 'completed') return signed.size;
        if (Date.now() - started > DEMO_SIGN_TIMEOUT_MS) {
          throw new Error(`逾時：等了 ${Math.round(DEMO_SIGN_TIMEOUT_MS / 1000)} 秒，網站還沒收到完成通知（已在點點簽沙盒簽 ${signed.size} 位，合約狀態 ${contract.data.status}${lastRetry ? `；最後一次取得簽署連結${lastRetry}` : ''}）`);
        }
        // 重新開文件頁：網站輪到下一位時，按鈕換成下一位的姓名
        await visit(page, `/contracts/${contractId}`);
        await buttons().first().waitFor({ timeout: 30_000 }).catch(() => undefined);
        // 畫面同時有幾個按鈕時，挑還沒簽的那一位
        const labels = await buttons().allInnerTexts();
        const index = labels.findIndex((l) => !signed.has(l));
        if (index >= 0) {
          const label = labels[index];
          const button = buttons().nth(index);
          const response = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/contracts/${contractId}/sign-link` && r.request().method() === 'GET', { timeout: 60_000 });
          await button.click();
          const res = await response;
          const outcome = signLinkOutcome(res.status(), await res.json().catch(() => null));
          const feedback = page.getByRole('status').filter({ hasText: /簽署連結/ }).or(page.getByRole('alert').filter({ hasText: /簽署連結|失敗/ }));
          const shown = await feedback.first().innerText({ timeout: 30_000 }).catch(() => '（30 秒內沒有看到回饋文字）');
          // 等待中會一再按同一個按鈕：回饋和上一次相同就不重複記
          if (shown !== lastFeedback) note(`8. 按「${label}」後的回饋`, shown);
          lastFeedback = shown;
          if (outcome.link) {
            await quickSign(outcome.link); // 只認點點簽沙盒的網址；錯誤訊息不含連結
            signed.add(label);
            lastRetry = '';
            note('8. 點點簽沙盒', `${label.replace(/^取得|的簽署連結$/g, '')}已用 Quick Sign 簽完，等網站收到通知`);
          } else {
            // 點點簽的任務建好後約 10 秒才能簽（400035 task_not_waiting），或網站還沒更新：等一下再按，到簽署等待的上限才失敗
            if (outcome.retry !== lastRetry) note('8. 取得簽署連結', `${outcome.retry}，等一下再按`);
            lastRetry = outcome.retry ?? '';
          }
        }
        await sleep(pollInterval(Date.now() - started));
      }
    },
    version: readVersion,
    async completeDocument(page: Page, caseId: string, type) {
      // 取得文件簽署連結的 API 還沒有驗收範例，先確認文件存在再明確失敗
      await must(page, '讀案件文件', 'GET', `/api/cases/${caseId}`);
      throw new Error(`示範站的 ${type} 簽署（點點簽沙盒）還沒有寫：缺文件簽署連結的取得方式，見 e2e/walkthrough/target-demo.ts`);
    },
  };
}
