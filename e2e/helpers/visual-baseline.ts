import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { baselineFileName, candidateFileName } from '../../scripts/e2e/visual-baseline-map.mjs';
import { decideBaseline } from './visual-baseline-decision';

// 設計系統展示站的截圖比對（#1132）。使用者的要求是「只確認界面是正確的」，所以只比畫面，不看後端。
// - 基準是 1 倍（scale: 'css'）的整頁或視窗截圖，進版控；位置由 playwright.config.ts 的 snapshotPathTemplate 決定。
// - 基準只能取自 CI（Linux 字型）。開發機（非 Linux）不比對，印出原因並在測試記錄留下 baseline-skipped，不算比對通過。
// - 每次執行都把 1 倍候選圖存成 e2e/screenshots/design-system-baseline-<主題>-<頁名>.png，由 CI 的 design-system-screenshots 產物上傳。
//   沒有基準時測試失敗；更新基準用 npm run e2e:baseline:update -- <run id>（見 docs/agents/ui.md）。
// - 展示站的畫面沒有時間與隨機編號（展示站的元件與示範資料都寫在程式裡），所以沒有加遮罩。

/** 容許的差異：只留給文字邊緣的抗鋸齒雜訊。同一台機器的同一頁連拍兩次必須一致。 */
export const BASELINE_COMPARE = { threshold: 0.1, maxDiffPixels: 100 } as const;

/** 關掉轉場與動畫：元件有 transition-all，改了樣式或切換密度後立刻拍，拍到的是轉場的起點。 */
const FREEZE_MOTION = '*, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; caret-color: transparent !important; }';

type ShotOptions = { path?: string; scale?: 'css' | 'device'; fullPage?: boolean };

/**
 * 截圖。fullPage 為真時，外殼只有工作區會捲動，所以先把視窗拉到內容那麼高再拍，拍完還原。
 * 給人看的 2 倍截圖（scale 預設 device）與進版控的 1 倍基準（scale: 'css'）共用。
 */
export async function pageShot(page: Page, options: ShotOptions = {}): Promise<Buffer> {
  const { path, scale = 'device', fullPage = true } = options;
  if (!fullPage) return page.screenshot({ path, scale, animations: 'disabled', caret: 'hide' });
  const original = page.viewportSize();
  const total = await page.evaluate(() => {
    const scrollers = Array.from(document.querySelectorAll<HTMLElement>('*')).filter((el) => el.scrollHeight > el.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY));
    const extra = scrollers.reduce((max, el) => Math.max(max, el.scrollHeight - el.clientHeight), 0);
    return Math.max(document.documentElement.scrollHeight, window.innerHeight + extra);
  });
  if (original) await page.setViewportSize({ width: original.width, height: Math.min(total, 16000) });
  try {
    return await page.screenshot({ path, fullPage: true, scale, animations: 'disabled', caret: 'hide' });
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

/** 把 buffer 跟 testInfo 的快照檔比。差異時丟出例外（含差異像素數與尺寸）。 */
export async function compareToSnapshot(buffer: Buffer, snapshotFile: string): Promise<void> {
  expect(buffer).toMatchSnapshot(snapshotFile, BASELINE_COMPARE);
}

type CheckOptions = {
  /** 整頁（預設）或只拍視窗。 */
  fullPage?: boolean;
  /** 自我檢查用：覆寫作業系統。 */
  platform?: string;
};

/**
 * 拍 1 倍的候選圖並和基準比對，回傳問題說明（沒有問題回傳空陣列）。
 * - 非 Linux：不比對，留下 baseline-skipped，回傳空陣列（這不算比對通過，記錄在測試的 annotations）。
 * - Linux 沒有基準：回傳「還沒有基準」。
 * - 有差異：回傳哪一頁有差異。
 */
export async function checkBaseline(page: Page, info: TestInfo, theme: 'reui' | 'linear', name: string, options: CheckOptions = {}): Promise<string[]> {
  const label = `${theme}/${name}`;
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.addStyleTag({ content: FREEZE_MOTION }).catch(() => undefined);
  const buffer = await pageShot(page, { scale: 'css', fullPage: options.fullPage ?? true });
  // 候選圖每次都存：沒有基準時它就是要放進基準位置的圖，有差異時它是新的樣子
  const candidate = `e2e/screenshots/${candidateFileName(theme, name)}`;
  mkdirSync(dirname(candidate), { recursive: true });
  writeFileSync(candidate, buffer);

  const file = baselineFileName(theme, name);
  const platform = options.platform ?? process.platform;
  const decision = decideBaseline({ platform, baselineExists: existsSync(info.snapshotPath(file)) });
  if (decision === 'skip-platform') {
    const reason = `${label}：沒有比對截圖。基準取自 CI 的 Linux 字型，這台是 ${platform}，字型不同會誤報`;
    console.log(`[截圖比對略過] ${reason}`);
    info.annotations.push({ type: 'baseline-skipped', description: reason });
    return [];
  }
  if (decision === 'missing') return [`${label}：還沒有基準圖。候選圖在 CI 的 design-system-screenshots 產物（${candidateFileName(theme, name)}）；看過圖之後用 npm run e2e:baseline:update -- <run id> 放進基準位置`];
  try {
    await compareToSnapshot(buffer, file);
    return [];
  } catch (error) {
    return [`${label}：和基準不同（${error instanceof Error ? error.message.split('\n')[0] : String(error)}）。新的樣子是候選圖 ${candidateFileName(theme, name)}`];
  }
}
