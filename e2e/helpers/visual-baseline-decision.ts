// 截圖比對這一次怎麼做（#1132）。純函式，守門測試（src/lib/ui-structure/visual-baseline.guard.test.ts）直接測它。

export type BaselineDecision = 'skip-platform' | 'missing' | 'compare';

/**
 * 基準只取自 CI（Linux 字型）。開發機（非 Linux）字型不同，比對會誤報，所以不比對，而且這不算比對通過（呼叫端要留下記錄）。
 * Linux 沒有基準時是「缺基準」，測試必須失敗，不得默默通過。
 */
export function decideBaseline(input: { platform: string; baselineExists: boolean }): BaselineDecision {
  if (input.platform !== 'linux') return 'skip-platform';
  return input.baselineExists ? 'compare' : 'missing';
}
