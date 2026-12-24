import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk } from '@/lib/http';
import { OrgContextRequired, Unauthenticated } from '@/lib/request-context';
import { signing } from '@/lib/signing-module';
import { AUTOMATION_TASK_THRESHOLD } from '@/lib/signing-module/task-quota';

// 簽署服務商的任務額度（#1445）：點點簽沙盒往回 24 小時已建立幾個任務、上限幾個、最早什麼時候釋出下一份。
// 部署後驗收沒有點點簽的金鑰，用驗收帳號登入後讀這裡，達到自動流程的門檻（automation_threshold）就不送簽。
// 要以組織身分登入才讀得到。回應只有數字與時間，不含任務內容、檔名、簽署人資料或金鑰。模擬簽署與正式環境回 applicable: false。
export async function GET() {
  // 不讀任何組織的資料，所以不開組織交易、不經 authorize()；只限定組織身分（業者與屋主），和送簽的人相同
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind !== 'org') return jsonError(403, new OrgContextRequired().message);
  try {
    const quota = await signing.taskQuota();
    if (!quota.applicable) return jsonOk({ data: { applicable: false } });
    return jsonOk({
      data: {
        applicable: true,
        used: quota.used,
        limit: quota.limit,
        automation_threshold: AUTOMATION_TASK_THRESHOLD,
        next_release_at: quota.nextReleaseAt,
        release_times: quota.releaseTimes,
      },
    });
  } catch (error) {
    // 原始回應可能帶任務內容，只記類別
    console.error(`[signing-quota] 查任務額度失敗：${error instanceof Error ? error.name : typeof error}`);
    return jsonError(502, '查不到電子簽署服務的任務額度，請稍後再試');
  }
}
