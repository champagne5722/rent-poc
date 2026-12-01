import { describe, expect, it } from 'vitest';
import { MANAGEMENT_WIZARD_STEPS, WIZARD_STEPS } from '@/lib/contract-wizard';
import { OWNER_STEP_TITLES } from '@/lib/mandate-requests/owner-steps';
import { readRepoFile, stripComments, uiStructureSources } from './source-scan';

// K17：步驟條至多 5 步，每步標籤至多 12 個字元（backoffice-ui 的 references/navigation.md「步驟條」）。
// 守門測試讀步驟的常數，不渲染。範圍內每一處 <Steps> 都要在 STEP_SITES 登記，多出一處時測試失敗，逼人補登記。

const MAX_STEPS = 5;
const MAX_LABEL_CHARS = 12;

interface StepSite {
  file: string;
  /** 步驟標籤；null 表示標籤來自執行期的資料，不在這裡檢查，原因寫在 note。 */
  labels: readonly string[] | null;
  note: string;
}

const STEP_SITES: readonly StepSite[] = [
  { file: 'src/components/contract-wizard/WizardFrame.tsx', labels: WIZARD_STEPS.map((s) => s.title), note: 'WIZARD_STEPS（合約精靈）' },
  {
    file: 'src/components/contract-wizard/WizardFrame.tsx',
    labels: MANAGEMENT_WIZARD_STEPS.map((s) => s.title),
    note: 'MANAGEMENT_WIZARD_STEPS（委託管理精靈，同一個 <Steps>，#261）',
  },
  {
    file: 'src/components/mandate-requests/OwnerRequestSteps.tsx',
    labels: Object.values(OWNER_STEP_TITLES),
    note: 'OWNER_STEP_TITLES（屋主的申請步驟）',
  },
  {
    file: 'src/components/ContractDetail.tsx',
    labels: null,
    note: '合約詳情的簽署進度是直式清單，步驟與標籤隨簽署人而變（「待某某簽署」），不是精靈的步驟條，不檢查項數與字數',
  },
];

describe('K17 步驟條', () => {
  it('範圍內每一處 <Steps> 都已登記：多出一處時，把它的步驟常數補進 STEP_SITES', () => {
    const used = uiStructureSources().filter((p) => /<Steps[\s>]/.test(stripComments(readRepoFile(p))));
    const registered = STEP_SITES.map((s) => s.file);
    const missing = used.filter((p) => !registered.includes(p));
    expect(missing, `K17：這些檔案有 <Steps> 但沒有登記：${missing.join('、')}。改法：把步驟標籤的常數加進 STEP_SITES，見 backoffice-ui 的「步驟條」。`).toEqual([]);
    const stale = registered.filter((p) => !used.includes(p));
    expect(stale, `K17：這些登記對不到 <Steps>，請移除：${stale.join('、')}`).toEqual([]);
  });

  for (const site of STEP_SITES) {
    if (!site.labels) continue;
    const labels = site.labels;
    it(`${site.note}：至多 ${MAX_STEPS} 步，標籤至多 ${MAX_LABEL_CHARS} 個字元`, () => {
      expect(labels.length, `K17 步驟條超過 ${MAX_STEPS} 步：${site.file}。改法：拆成新的一頁或合併步驟，見 backoffice-ui 的「步驟條」。`).toBeLessThanOrEqual(MAX_STEPS);
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        expect([...label].length, `K17 標籤「${label}」超過 ${MAX_LABEL_CHARS} 個字元：${site.file}。改法：縮短標籤，見 backoffice-ui 的「步驟條」。`).toBeLessThanOrEqual(MAX_LABEL_CHARS);
      }
    });
  }
});
