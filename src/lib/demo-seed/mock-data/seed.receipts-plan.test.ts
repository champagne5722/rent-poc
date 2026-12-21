import { describe, expect, it } from 'vitest';
import type { CaseRec } from './cases';
import { addDays, type SpecDate } from './dates';
import { createSeedCtx } from './seed/run';
import { meterOn } from './seed/move-out';
import { startedRentRecs } from './seed/move-in';
import { rentPlanOf } from './seed/receipts';

// 租金入帳的計畫（#1205）：示範資料的日期依執行日平移，資料庫的應收期別卻照日曆月切。
// 所以任何一天執行，都要算得出「到期的期別全部入帳，只留 L-05e 最後一期」。純函式，不碰資料庫；資料庫的結果由 seed.run-dates.test.ts 驗。

const START: SpecDate = '2026-07-01';
const ctxOn = (day: SpecDate) => createSeedCtx({ now: new Date(`${day}T10:00:00+08:00`) });

describe('租金入帳的計畫：連續 400 個執行日', () => {
  const days = Array.from({ length: 400 }, (_, i) => addDays(START, i));

  it('到期未入帳的只有 L-05e 的一期，而且是它最後一個已到期的期別', () => {
    for (const day of days) {
      const ctx = ctxOn(day);
      const unpaid = startedRentRecs(ctx.data.cases as readonly CaseRec[]).flatMap((rec) => rentPlanOf(ctx, rec).unpaid.map((p) => ({ code: rec.code, dueOn: p.dueOn })));
      expect(unpaid.map((u) => u.code), day).toEqual(['L-05e']);
      // 付款日是每月 5 日：最後一個已到期的期別，是執行日當天或之前最近的 5 日
      const month = Number(day.slice(8)) >= 5 ? day.slice(0, 7) : addDays(`${day.slice(0, 7)}-01` as SpecDate, -1).slice(0, 7);
      expect(unpaid[0].dueOn, day).toBe(`${month}-05`);
    }
  });

  it('入帳日不早於租期開始，不晚於到期日與執行日；委託已結束的案件不晚於委託結束日；期別越後面入帳日不會越早', () => {
    for (const day of days) {
      const ctx = ctxOn(day);
      for (const rec of startedRentRecs(ctx.data.cases as readonly CaseRec[])) {
        const { paid } = rentPlanOf(ctx, rec);
        expect(paid.length, `${day} ${rec.code}`).toBeGreaterThan(0);
        paid.forEach((p, i) => {
          const at = `${day} ${rec.code} ${p.periodKey}`;
          expect(p.valueDate >= rec.termStart!, at).toBe(true);
          expect(p.valueDate <= p.dueOn, at).toBe(true);
          expect(p.valueDate <= day, at).toBe(true);
          if (i > 0) expect(p.valueDate >= paid[i - 1].valueDate, at).toBe(true);
        });
        // M-06b 在 L-06c 租期結束前一個月終止，E 之後不能再登錄
        if (rec.code === 'L-06c') {
          const mandateEnd = ctx.data.cases.find((c) => c.code === 'M-06b')!.termEnd!;
          expect(paid.at(-1)!.valueDate <= mandateEnd, day).toBe(true);
        }
      }
    }
  });
});

describe('電表與瓦斯度數', () => {
  it('同一個租賃單位的度數隨日期增加：入住小於退租，下一件的入住不小於上一件的退租', () => {
    const ctx = ctxOn('2026-12-17');
    const [inOld, outOld, inNew] = (['2024-09-01', '2026-08-31', '2026-09-15'] as SpecDate[]).map((d) => meterOn(ctx, d));
    for (const kind of ['electricity', 'gas'] as const) {
      expect(inOld[kind]).toBeGreaterThan(0);
      expect(inOld[kind]).toBeLessThan(outOld[kind]);
      expect(outOld[kind]).toBeLessThan(inNew[kind]);
    }
  });
});
