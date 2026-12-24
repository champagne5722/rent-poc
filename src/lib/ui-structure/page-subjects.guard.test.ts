import { describe, expect, it } from 'vitest';
import { ROUTE_REGISTRY } from './route-registry.mjs';
import { listFiles } from './source-scan';
import { NO_SUBJECT, PAGE_SUBJECTS, SUBJECTS, SUBJECT_EXCEPTIONS, basisProblems, pageType, subjectProblems } from './page-subjects.mjs';

// G7（#1424）：同一個主角、同一種頁面，只能有一頁。主角登記在 page-subjects.mjs，以路由為鍵，不動 route-registry.mjs 的列。
// 設計原則 3（docs/agents/practices.md）：開工前先查有沒有現成的頁面能沿用。

const registryEntry = (route: string, kind: string): (typeof ROUTE_REGISTRY)[number] => ({ route, page: `src/app${route}/page.tsx`, mains: [], template: 'info', status: 'pending', kind });
const CASE_SUBJECT = '案件';
const adrIds = () => new Set(listFiles('docs/adr', (path) => path.endsWith('.md')).map((path) => path.split('/').pop()!.slice(0, 4)));

describe('pageType：頁面種類', () => {
  it('列表、詳情、引導式建立各自成一類，其他種類沿用原名', () => {
    expect(pageType('列表')).toBe('列表');
    expect(pageType('詳情')).toBe('詳情');
    expect(pageType('引導式建立')).toBe('建立');
    expect(pageType('設定')).toBe('設定');
  });
});

describe('subjectProblems：判斷', () => {
  const subjects = { '/a': CASE_SUBJECT, '/a/[id]': CASE_SUBJECT, '/b': CASE_SUBJECT };
  const registry = [registryEntry('/a', '列表'), registryEntry('/a/[id]', '詳情'), registryEntry('/b', '列表')];

  it('同一個主角、同一種頁面有第二頁時失敗，訊息寫出已有的那一頁與例外怎麼登記', () => {
    const problems = subjectProblems({ registry, subjects, exceptions: [], subjectNames: [CASE_SUBJECT] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/a');
    expect(problems[0]).toContain('/b');
    expect(problems[0]).toContain('SUBJECT_EXCEPTIONS');
    expect(problems[0]).toContain('沿用');
  });

  it('同一個主角的列表與詳情不誤擋', () => {
    expect(subjectProblems({ registry: registry.slice(0, 2), subjects: { '/a': CASE_SUBJECT, '/a/[id]': CASE_SUBJECT }, exceptions: [], subjectNames: [CASE_SUBJECT] })).toEqual([]);
  });

  it('不同主角的同種頁面不誤擋', () => {
    const otherSubjects = { '/a': CASE_SUBJECT, '/b': '詢問' };
    expect(subjectProblems({ registry: [registry[0], registry[2]], subjects: otherSubjects, exceptions: [], subjectNames: [CASE_SUBJECT, '詢問'] })).toEqual([]);
  });

  it('登記成例外的第二頁不擋，也不算進別頁的重複', () => {
    const exceptions = [{ match: '/b', basis: ['ADR-0100'] }];
    expect(subjectProblems({ registry, subjects, exceptions, subjectNames: [CASE_SUBJECT] })).toEqual([]);
  });

  it('例外用前綴比對整批路由', () => {
    const prefixRegistry = [registryEntry('/a', '列表'), registryEntry('/t', '列表'), registryEntry('/t/x', '列表')];
    const prefixSubjects = { '/a': CASE_SUBJECT, '/t': CASE_SUBJECT, '/t/x': CASE_SUBJECT };
    expect(subjectProblems({ registry: prefixRegistry, subjects: prefixSubjects, exceptions: [{ match: '/t', basis: ['ADR-0100'] }], subjectNames: [CASE_SUBJECT] })).toEqual([]);
  });

  it('沒有登記主角的頁面失敗，訊息寫怎麼改', () => {
    const problems = subjectProblems({ registry: [registryEntry('/z', '列表')], subjects: {}, exceptions: [], subjectNames: [CASE_SUBJECT] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/z');
    expect(problems[0]).toContain('PAGE_SUBJECTS');
  });

  it('主角名稱不在 SUBJECTS 清單、或對不到頁面的登記，失敗', () => {
    expect(subjectProblems({ registry: [registryEntry('/z', '列表')], subjects: { '/z': '新東西' }, exceptions: [], subjectNames: [CASE_SUBJECT] })).toHaveLength(1);
    expect(subjectProblems({ registry: [], subjects: { '/old': CASE_SUBJECT }, exceptions: [], subjectNames: [CASE_SUBJECT] })).toHaveLength(1);
  });

  it('無主角只給重導、找不到、其他三種頁面用', () => {
    expect(subjectProblems({ registry: [registryEntry('/r', '重導')], subjects: { '/r': NO_SUBJECT }, exceptions: [], subjectNames: [CASE_SUBJECT] })).toEqual([]);
    expect(subjectProblems({ registry: [registryEntry('/r', '列表')], subjects: { '/r': NO_SUBJECT }, exceptions: [], subjectNames: [CASE_SUBJECT] })).toHaveLength(1);
  });

  it('例外對不到任何頁面時失敗（退場後必須移除）', () => {
    expect(subjectProblems({ registry, subjects: { '/a': CASE_SUBJECT, '/a/[id]': CASE_SUBJECT, '/b': '詢問' }, exceptions: [{ match: '/gone', basis: ['ADR-0100'] }], subjectNames: [CASE_SUBJECT, '詢問'] })).toHaveLength(1);
  });
});

describe('basisProblems：例外的依據（離線檢查，不查 GitHub）', () => {
  const adrExists = (id: string) => id === '0100';

  it('有依據、寫法對時通過', () => {
    expect(basisProblems({ match: '/t', basis: ['ADR-0100'] }, adrExists)).toEqual([]);
    expect(basisProblems({ match: '/o', basis: ['#1426'] }, adrExists)).toEqual([]);
  });

  it('沒有依據時失敗', () => {
    expect(basisProblems({ match: '/t', basis: [] }, adrExists)).toHaveLength(1);
  });

  it('決策紀錄查不到時失敗', () => {
    expect(basisProblems({ match: '/t', basis: ['ADR-9999'] }, adrExists)).toHaveLength(1);
  });

  it('票號只檢查寫法，不查票存不存在', () => {
    expect(basisProblems({ match: '/t', basis: ['#777'] }, adrExists)).toEqual([]);
  });

  it('格式不對時失敗', () => {
    expect(basisProblems({ match: '/t', basis: ['隨便寫'] }, adrExists)).toHaveLength(1);
    expect(basisProblems({ match: '/t', basis: ['#'] }, adrExists)).toHaveLength(1);
  });
});

describe('G7 真實登記', () => {
  it('每一頁都有主角，同一個主角同一種頁面只有一頁', () => {
    const problems = subjectProblems({ registry: ROUTE_REGISTRY, subjects: PAGE_SUBJECTS, exceptions: SUBJECT_EXCEPTIONS, subjectNames: Object.keys(SUBJECTS) });
    expect(problems, `G7：\n${problems.join('\n')}`).toEqual([]);
  });

  it('每筆例外都寫了查得到的依據', () => {
    const ids = adrIds();
    const problems = SUBJECT_EXCEPTIONS.flatMap((exception) => basisProblems(exception, (id) => ids.has(id)));
    expect(problems, `G7：${problems.join('；')}`).toEqual([]);
  });

  it('先登記三類例外：承租人、展示站原型、屋主舊的案件頁', () => {
    const findException = (match: string) => SUBJECT_EXCEPTIONS.find((exception) => exception.match === match);
    expect(findException('/tenant')?.basis).toContain('ADR-0100');
    expect(findException('/settings/design-system/prototypes')?.basis).toContain('ADR-0119');
    expect(findException('/owner/cases/[id]')?.basis).toEqual(['#1426']);
    expect(adrIds().size).toBeGreaterThan(0);
  });
});
