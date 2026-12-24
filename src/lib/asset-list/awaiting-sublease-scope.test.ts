import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile } from '@/lib/ui-structure/source-scan';

// 待轉租（#1323）只給承租這個單位的包租業者，在後台的資產畫面。租屋前台是給找房子的人看的公開頁，不出現這個詞，也不用流動狀況的推導。
// 屋主的畫面由 live-rows.test.ts、AssetListNext.test.ts 與 AssetDetailNext.test.ts 的資料與畫面測試守住：屋主的列沒有這個狀況。

const FRONT_DIRS = ['src/app/rent', 'src/components/front', 'src/lib/front', 'src/lib/listings'];
const isSource = (path: string) => /\.(ts|tsx|css)$/.test(path) && !/\.test\./.test(path);

describe('租屋前台不出現待轉租（#1323）', () => {
  const files = FRONT_DIRS.flatMap((dir) => listFiles(dir, isSource));

  it('有檢查到前台的檔案', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('前台的程式碼沒有「待轉租」與它的狀態碼，也不用資產的流動狀況推導', () => {
    for (const file of files) {
      const src = readRepoFile(file);
      expect(src, file).not.toContain('待轉租');
      expect(src, file).not.toContain('awaiting_sublease');
      expect(src, file).not.toMatch(/asset-list\/flow|FLOW_STATUS_LABEL|deriveFlowStatus/);
    }
  });
});
