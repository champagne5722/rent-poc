import { describe, expect, it } from 'vitest';
import { decideBaseline } from '../../../e2e/helpers/visual-baseline-decision';
import { EXPECTED_BASELINES, THEMES, baselinePath, candidateFileName, parseCandidate, planBaselineUpdate } from '../../../scripts/e2e/visual-baseline-map.mjs';
import { readRepoFile } from './source-scan';

// 展示站截圖比對基準的守門（#1132）。基準只能取自 CI（Linux 字型），開發機不比對；沒有基準時測試必須失敗。
// 這裡守純函式的判斷，e2e 的實際比對只在 CI 跑。

describe('決定這次比對怎麼做', () => {
  it('非 Linux 不比對，而且不算通過', () => {
    expect(decideBaseline({ platform: 'darwin', baselineExists: true })).toBe('skip-platform');
    expect(decideBaseline({ platform: 'darwin', baselineExists: false })).toBe('skip-platform');
    expect(decideBaseline({ platform: 'win32', baselineExists: true })).toBe('skip-platform');
  });

  it('Linux 沒有基準時是「缺基準」，不是通過', () => {
    expect(decideBaseline({ platform: 'linux', baselineExists: false })).toBe('missing');
  });

  it('Linux 有基準時比對', () => {
    expect(decideBaseline({ platform: 'linux', baselineExists: true })).toBe('compare');
  });
});

describe('基準與候選圖的檔名', () => {
  it('候選圖檔名可以還原成主題與頁名', () => {
    expect(candidateFileName('reui', 'tokens-compact')).toBe('design-system-baseline-reui-tokens-compact.png');
    expect(parseCandidate('design-system-baseline-reui-tokens-compact.png')).toEqual({ theme: 'reui', name: 'tokens-compact' });
    expect(parseCandidate('design-system-baseline-linear-overview.png')).toEqual({ theme: 'linear', name: 'overview' });
  });

  it('給人看的 2 倍截圖與未知主題不是候選圖', () => {
    expect(parseCandidate('design-system-reui-overview.png')).toBeNull();
    expect(parseCandidate('design-system-baseline-unknown-overview.png')).toBeNull();
  });

  it('基準放在 Playwright snapshotPathTemplate 算出來的位置', () => {
    // snapshotPathTemplate：'{testDir}/screenshots/{testFilePath}/{arg}{ext}'，testFilePath 從 testDir（e2e）算起
    expect(baselinePath('reui', 'overview')).toBe('e2e/screenshots/flows/design-system-reui.e2e.ts/reui-overview.png');
    expect(baselinePath('linear', 'demo-list')).toBe('e2e/screenshots/flows/design-system-showcase.e2e.ts/linear-demo-list.png');
    expect(readRepoFile('playwright.config.ts')).toContain("snapshotPathTemplate: '{testDir}/screenshots/{testFilePath}/{arg}{ext}'");
  });

  it('ReUI 版 17 頁、Linear 版 7 頁', () => {
    expect(EXPECTED_BASELINES.reui).toHaveLength(17);
    expect(EXPECTED_BASELINES.linear).toHaveLength(7);
  });

  it('每個預期的頁名都在對應的測試檔裡出現', () => {
    for (const [theme, spec] of Object.entries(THEMES)) {
      const source = readRepoFile(`e2e/flows/${spec}`);
      for (const name of EXPECTED_BASELINES[theme as keyof typeof EXPECTED_BASELINES]) {
        expect(source, `${theme} 的 ${name} 沒有接上截圖比對`).toContain(`'${name}'`);
      }
      expect(source).toContain('checkBaseline');
    }
  });
});

describe('更新基準的計畫', () => {
  const a = Buffer.from('a');
  const b = Buffer.from('b');
  const existing = (files: Record<string, Buffer>) => (path: string) => files[path] ?? null;

  it('新頁加入，內容一樣的略過', () => {
    const plan = planBaselineUpdate(
      new Map([
        ['design-system-baseline-reui-overview.png', a],
        ['design-system-baseline-reui-single.png', a],
      ]),
      existing({ [baselinePath('reui', 'single')]: a }),
    );
    expect(plan.add.map((p) => p.page)).toEqual(['reui/overview']);
    expect(plan.same.map((p) => p.page)).toEqual(['reui/single']);
    expect(plan.change).toEqual([]);
  });

  it('內容不同的頁列在 change，指出是哪一頁', () => {
    const plan = planBaselineUpdate(new Map([['design-system-baseline-linear-demo-list.png', b]]), existing({ [baselinePath('linear', 'demo-list')]: a }));
    expect(plan.change.map((p) => p.page)).toEqual(['linear/demo-list']);
    expect(plan.change[0].dest).toBe(baselinePath('linear', 'demo-list'));
  });

  it('看不懂的檔名列在 unknown，不寫入', () => {
    const plan = planBaselineUpdate(new Map([['design-system-baseline-foo-x.png', a]]), existing({}));
    expect(plan.unknown).toEqual(['design-system-baseline-foo-x.png']);
    expect(plan.add).toEqual([]);
  });

  it('預期清單以外的頁名（例如自我檢查留下的）列在 unknown，不寫入', () => {
    const plan = planBaselineUpdate(new Map([['design-system-baseline-reui-selfcheck-no-such-page.png', a]]), existing({}));
    expect(plan.unknown).toEqual(['design-system-baseline-reui-selfcheck-no-such-page.png']);
    expect(plan.add).toEqual([]);
  });
});
