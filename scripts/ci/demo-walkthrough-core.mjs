import { redact, scrubLinks } from './demo-acceptance-core.mjs';

// 五種業務走查（#1278）的純邏輯：步驟紀錄、停在哪一步、必備截圖的對照與摘要。不碰網路與瀏覽器。
// 走查的步驟在 e2e/walkthrough/，這裡只管紀錄。規則：
// - 一個業務的某一步失敗，記成失敗並停在那一步，不改用 API 繞過；其他業務照走。
// - 失敗的那一步也留一張截圖，看得出停在哪個畫面。
// - 失敗原因與摘要不得含密碼、驗證碼、token 與簽署連結的完整網址。

export const BUSINESSES = [
  { key: 'lease', label: '租賃' },
  { key: 'management', label: '委託管理' },
  { key: 'master_lease', label: '包租' },
  { key: 'sublease', label: '轉租' },
  { key: 'letting_mandate', label: '委託租賃' },
];

/** 票 #1278 驗收條件要求的截圖。步驟以 shotId 登記，通過而且有截圖才算有。 */
export const REQUIRED_SHOTS = [
  { id: 'asset-list-flow-menu', business: 'lease', description: '資產列表的「發起流動」' },
  { id: 'asset-detail-flow-menu', business: 'lease', description: '資產詳情的「發起流動」' },
  { id: 'management-created-by-practice', business: 'management', description: '業者直接建立委託管理案件' },
  { id: 'letting-mandate-created-by-practice', business: 'letting_mandate', description: '業者直接建立委託租賃案件' },
  { id: 'sublet-asset-list', business: 'sublease', description: '整戶分租後的資產列表' },
  { id: 'sublet-asset-detail', business: 'sublease', description: '整戶分租後的資產詳情' },
  { id: 'sublease-consent-delivery', business: 'sublease', description: '轉租送簽時每位承租人的附件二交付狀態' },
];

/** 截圖檔名：業務代號/兩位序號-步驟名稱。步驟名稱的符號與路徑字元換成連字號。 */
export function shotFileName(businessKey, n, label) {
  const slug = String(label)
    .replace(/[\s/\\:：，,。.、「」『』()（）"'?？*<>|]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${businessKey}/${String(n).padStart(2, '0')}-${slug || 'step'}.png`;
}

/**
 * @param shoot 拍一張截圖到指定的相對檔名（由呼叫端綁定頁面與輸出目錄）。
 * @param secrets 失敗原因寫進紀錄前先遮掉的值。
 */
/** 單步的時間上限：畫面步驟 120 秒，API 與簽署步驟 240 秒。步驟可用 timeoutMs 覆寫（示範站的簽署最長 30 分鐘）。 */
export const STEP_TIMEOUT_MS = { screen: 120_000, api: 240_000 };

/**
 * @param {{ shoot: (file: string) => Promise<void>, secrets?: string[], onUpdate?: (key: string, snapshot: any) => void, stepTimeoutMs?: { screen: number, api: number } }} options
 */
export function createRecorder({ shoot, secrets = [], onUpdate = () => {}, stepTimeoutMs = STEP_TIMEOUT_MS }) {
  const businesses = [];
  const steps = [];
  // 終端機色碼（ESC[...m）會讓摘要的錯誤訊息變成亂碼，先拿掉
  const clean = (text) => scrubLinks(redact(String(text).replace(/\u001b\[[0-9;]*m/g, ''), secrets)).slice(0, 300);

  async function takeShot(key, n, label) {
    try {
      const file = shotFileName(key, n, label);
      await shoot(file);
      return file;
    } catch {
      return null; // 截圖失敗不讓步驟失敗；紀錄裡 shot 是 null，必備截圖的對照會發現
    }
  }

  async function business(key, fn) {
    const info = BUSINESSES.find((b) => b.key === key);
    if (!info) throw new Error(`未知的業務：${key}`);
    const record = { key, label: info.label, ok: true, stoppedAt: null };
    businesses.push(record);
    let n = 0;
    // 每一步與結束都通知呼叫端存檔：Playwright 測試失敗或逾時後會換行程，記憶體裡的紀錄會消失
    const publish = (finished) => onUpdate(key, { business: { ...record }, steps: steps.filter((x) => x.business === key), finished });
    class Stop extends Error {}
    const b = {
      async step(label, mode, run, { shot = false, shotId = null, gap = null, timeoutMs = stepTimeoutMs[mode] ?? stepTimeoutMs.api } = {}) {
        n += 1;
        const started = Date.now();
        let timer;
        try {
          await Promise.race([
            run(),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(`逾時：這一步超過 ${Math.round(timeoutMs / 1000)} 秒`)), timeoutMs);
            }),
          ]);
          clearTimeout(timer);
        } catch (error) {
          clearTimeout(timer);
          const first = String(error instanceof Error ? error.message : error).split('\n')[0];
          const failShot = await takeShot(key, n, `${label}-失敗`);
          const step = { business: key, n, label, mode, ok: false, detail: clean(first), shot: failShot, shotExpected: true, shotId: null, gap, ms: Date.now() - started };
          steps.push(step);
          record.ok = false;
          record.stoppedAt = step;
          publish(false);
          throw new Stop(step.detail);
        }
        const file = shot ? await takeShot(key, n, label) : null;
        steps.push({ business: key, n, label, mode, ok: true, detail: '', shot: file, shotExpected: shot, shotId, gap, ms: Date.now() - started });
        publish(false);
      },
    };
    try {
      await fn(b);
    } catch (error) {
      if (!(error instanceof Stop)) {
        // 步驟以外的例外（程式錯誤）也算這個業務失敗，不拖垮其他業務
        const step = { business: key, n: n + 1, label: '（步驟之外）', mode: 'api', ok: false, detail: clean(String(error instanceof Error ? error.message : error).split('\n')[0]), shot: null, shotExpected: false, shotId: null, gap: null, ms: 0 };
        steps.push(step);
        record.ok = false;
        record.stoppedAt = step;
      }
    }
    publish(true);
  }

  return { business, steps: () => steps, businesses: () => businesses };
}

/**
 * 缺少的截圖：必備截圖裡沒有「通過而且有截圖」的項目，加上要求截圖（shotExpected）卻沒存到的步驟
 * （截圖失敗，或載入中的骨架等不到消失）。
 */
export function missingShots(steps) {
  const required = REQUIRED_SHOTS.filter((req) => !steps.some((s) => s.ok && s.shot && s.shotId === req.id));
  const unsaved = steps
    .filter((s) => s.shotExpected && !s.shot)
    .map((s) => ({ id: `step:${s.business}:${s.n}`, business: s.business, description: `${BUSINESSES.find((b) => b.key === s.business)?.label ?? s.business}第 ${s.n} 步「${s.label}」沒有存到截圖` }));
  return [...required, ...unsaved];
}

/**
 * 從每個業務存下來的紀錄還原成 recorder 的形狀（businesses()、steps()）。沒有紀錄的業務不列（摘要寫未執行）；
 * 紀錄沒有收尾（finished 是 false）代表測試被逾時或行程中止，記成失敗並寫停在哪一步。
 */
export function fromSnapshots(snapshots) {
  const businesses = [];
  const steps = [];
  for (const snap of snapshots) {
    const record = { ...snap.business };
    if (!snap.finished && record.ok) {
      const last = snap.steps.at(-1);
      record.ok = false;
      record.stoppedAt = { business: record.key, n: (last?.n ?? 0) + 1, label: '（測試逾時或行程中止）', mode: 'screen', ok: false, detail: `執行到第 ${(last?.n ?? 0) + 1} 步時測試被中止，沒有收尾`, shot: null, shotExpected: false, gap: null };
    }
    businesses.push(record);
    steps.push(...snap.steps);
  }
  return { businesses: () => businesses, steps: () => steps };
}

const cell = (text) => String(text).replaceAll('|', '\\|');

/** workflow 的步驟摘要（Markdown）。target 是 local（PR 當下的程式）或 demo（示範站）。 */
export function renderWalkthroughSummary(recorder, { target, commit }) {
  const done = new Map(recorder.businesses().map((b) => [b.key, b]));
  const lines = [`## 五種業務走查（對象：${target === 'demo' ? '示範站' : 'PR 當下的程式，簽署走 mock'}，commit：${commit || '未知'}）`, '', '| 業務 | 結果 | 說明 |', '|---|---|---|'];
  for (const { key, label } of BUSINESSES) {
    const b = done.get(key);
    if (!b) lines.push(`| ${label} | 未執行 | |`);
    else if (b.ok) {
      const api = recorder.steps().filter((x) => x.business === key && x.gap).length;
      lines.push(`| ${label} | 通過 | 走到合約生效${api > 0 ? `（${api} 步用 API 代替）` : ''} |`);
    }
    else lines.push(`| ${label} | 失敗 | 停在第 ${b.stoppedAt.n} 步「${cell(b.stoppedAt.label)}」（${b.stoppedAt.mode}）：${cell(b.stoppedAt.detail)} |`);
  }
  lines.push('', '### 步驟', '', '| 業務 | 步驟 | 方式 | 結果 | 截圖 |', '|---|---|---|---|---|');
  for (const s of recorder.steps()) {
    const label = BUSINESSES.find((b) => b.key === s.business)?.label ?? s.business;
    lines.push(`| ${label} | ${s.n}. ${cell(s.label)} | ${s.mode === 'screen' ? '畫面' : 'API／備資料'} | ${s.ok ? '通過' : '失敗'} | ${s.shot ?? ''} |`);
  }
  // 完成的定義（#1278 留言）：填契約欄位、指派執業人員、放簽名框、記錄交付契約全文的日期都要走畫面。
  // 目前用 API 代替的步驟列在這裡，避免把「通過」誤讀成全部走畫面。
  const gaps = recorder.steps().filter((s) => s.gap);
  if (gaps.length > 0) {
    lines.push('', '### 目前用 API 代替、還沒走畫面的步驟', '');
    for (const s of gaps) lines.push(`- ${BUSINESSES.find((b) => b.key === s.business)?.label ?? s.business}：${s.n}. ${cell(s.label)}（${cell(s.gap)}）`);
  }
  const missing = missingShots(recorder.steps());
  if (missing.length > 0) lines.push('', '### 缺少的截圖', '', ...missing.map((m) => `- ${m.description}（${m.id}）`));
  return `${lines.join('\n')}\n`;
}
