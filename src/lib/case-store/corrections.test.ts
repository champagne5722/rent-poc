import { describe, expect, it } from 'vitest';
import { followCorrections, samePerson, type Correction } from './corrections';

// 更正 Email 紀錄的走法（#1475 第三輪）。續約草稿的乙方 Email（tenant-email.ts）與「是不是同一人」（renewal.ts）共用這一份。
// 純函式：輸入是依時間排好的更正紀錄（兩件案件合在一起），不讀資料庫。

const ev = (from: string, to: string, where: 'source' | 'renewal'): Correction & { where: 'source' | 'renewal' } => ({ from, to, where });

describe('followCorrections：照時間順序走更正紀錄，最後一次更正為準', () => {
  it.each([
    ['沒有更正', 'A', [], 'A'],
    ['來源案件 A 改 B', 'A', [ev('A', 'B', 'source')], 'B'],
    ['來源 A 改 B，續約 B 改回 A：續約案件之後的更正為準，回 A', 'A', [ev('A', 'B', 'source'), ev('A', 'B', 'renewal'), ev('B', 'A', 'renewal')], 'A'],
    ['續約 A 改 C，來源 C 改 D', 'A', [ev('A', 'C', 'renewal'), ev('C', 'D', 'source')], 'D'],
    ['和起點無關的更正不影響', 'A', [ev('X', 'Y', 'source')], 'A'],
    ['更正鏈超過 4 段', 'A', [ev('A', 'B', 'source'), ev('B', 'C', 'renewal'), ev('C', 'D', 'source'), ev('D', 'E', 'renewal'), ev('E', 'F', 'source'), ev('F', 'G', 'renewal')], 'G'],
    ['互相指回很多次', 'A', [ev('A', 'B', 'source'), ev('B', 'A', 'renewal'), ev('A', 'B', 'source'), ev('B', 'A', 'renewal'), ev('A', 'B', 'source')], 'B'],
  ])('%s', (_name, start, events, expected) => {
    expect(followCorrections(start, events)).toBe(expected);
  });
});

describe('samePerson：兩邊的更正紀錄連得起來就是同一人', () => {
  it('來源 A 改 B、續約 A 改 C：B 與 C 是同一人；和 D 不是', () => {
    const events = [ev('A', 'B', 'source'), ev('A', 'C', 'renewal')];
    expect(samePerson('C', 'B', events)).toBe(true);
    expect(samePerson('A', 'B', events)).toBe(true);
    expect(samePerson('D', 'B', events)).toBe(false);
  });
});

/** 固定種子的亂數，測試每次產生同一組輸入。 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('followCorrections：產生器組合的輸入（兩邊各 0 到 3 次更正，含互相指回與超過 4 段的鏈）', () => {
  const PEOPLE = ['A', 'B', 'C', 'D', 'E'];
  const random = rng(1475);
  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];

  /** 一組輸入：每件案件自己的成員依序被更正（更正前的人必須是那件案件現在的人），兩件案件的更正交錯排在一條時間線上。 */
  function generate(): { start: string; events: (Correction & { where: 'source' | 'renewal' })[] } {
    const start = 'A';
    const current = { source: start, renewal: start };
    const counts = { source: Math.floor(random() * 4), renewal: Math.floor(random() * 4) };
    const events: (Correction & { where: 'source' | 'renewal' })[] = [];
    while (counts.source + counts.renewal > 0) {
      const where = counts.source === 0 ? 'renewal' : counts.renewal === 0 ? 'source' : pick(['source', 'renewal'] as const);
      counts[where] -= 1;
      // 互相指回：有一半的機會更正成另一邊現在的人，或更正回起點
      const to = random() < 0.5 ? pick([current[where === 'source' ? 'renewal' : 'source'], start]) : pick(PEOPLE);
      if (to === current[where]) continue;
      events.push(ev(current[where], to, where));
      current[where] = to;
    }
    return { start, events };
  }

  /** at 之後還有沒有把人更正成 person 的紀錄（任一邊）。 */
  const correctedBackAfter = (events: readonly Correction[], at: number, person: string) => events.slice(at + 1).some((e) => e.to === person);

  it('2000 組輸入：收件人一定不是續約案件已更正掉、之後沒有再更正回來的 Email', () => {
    for (let i = 0; i < 2000; i += 1) {
      const { start, events } = generate();
      const result = followCorrections(start, events);
      events.forEach((e, at) => {
        if (e.where === 'renewal' && e.from === result) expect(correctedBackAfter(events, at, e.from), JSON.stringify({ events, result })).toBe(true);
      });
    }
  });

  it('2000 組輸入：續約案件沒有更正過時，收件人一定不是來源案件已更正掉、之後沒有再更正回來的 Email', () => {
    for (let i = 0; i < 2000; i += 1) {
      const { start, events } = generate();
      const sourceOnly = events.filter((e) => e.where === 'source');
      const result = followCorrections(start, sourceOnly);
      sourceOnly.forEach((e, at) => {
        if (e.from === result) expect(correctedBackAfter(sourceOnly, at, e.from), JSON.stringify({ sourceOnly, result })).toBe(true);
      });
    }
  });

  it('產生的輸入含互相指回與超過 4 段的鏈（產生器本身的檢查）', () => {
    const all = Array.from({ length: 2000 }, generate);
    expect(all.some(({ events }) => events.length > 4)).toBe(true);
    expect(all.some(({ events }) => events.some((e, i) => events.slice(0, i).some((p) => p.from === e.to && p.to === e.from)))).toBe(true);
  });
});
