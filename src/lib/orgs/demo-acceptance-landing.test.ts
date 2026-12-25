// 部署後驗收的「登入後的落點」與落點規則的對照（#1547）。
// 驗收（scripts/ci/demo-acceptance-landing.mjs）不抄落點的值：執行時從規則檔讀 CASE_LIST_PATH 與 SIMPLE_HOME_PATH，
// 只寫「哪種身分用哪一個」。這個測試守住那個對應：規則（landingPathFor、landingPath）改了而驗收沒有跟著改時失敗。
import { describe, expect, it } from 'vitest';
import { ACCOUNT_KINDS, expectedLanding, loadLandingPaths } from '../../../scripts/ci/demo-acceptance-landing.mjs';
import { ACCOUNTS, ORGANIZATIONS } from '../demo-seed/mock-data/organizations';
import { CASE_LIST_PATH, SIMPLE_HOME_PATH, landingPath, landingPathFor, type IdentityOption } from './onboarding-rules';

const option = (kind: IdentityOption['kind']): IdentityOption => ({ kind, label: kind, identity: { kind: 'org', orgId: 'org-1', role: 'admin' } } as unknown as IdentityOption);

describe('部署後驗收的落點對照規則層', () => {
  it('驗收讀到的兩個落點常數，等於規則層匯出的值', () => {
    expect(loadLandingPaths()).toEqual({ caseList: CASE_LIST_PATH, simpleHome: SIMPLE_HOME_PATH });
  });

  it.each(['practice', 'owner', 'operator'] as const)('身分 %s：驗收預期的頁等於 landingPathFor 的結果', (kind) => {
    expect(expectedLanding(kind, loadLandingPaths())).toBe(landingPathFor(option(kind)));
  });

  it.each(Object.entries(ACCOUNT_KINDS))('驗收帳號 %s（身分 %s）：預期的頁等於登入後的落地頁（landingPath）', (_key, kind) => {
    expect(expectedLanding(kind, loadLandingPaths())).toBe(landingPath([option(kind as IdentityOption['kind'])]));
  });

  // 三個示範帳號的身分種類對照種子：組織的 side 是 owner 就是屋主組織，operator 就是業者
  it.each([['admin', 'a.admin@example.com'], ['haoju', 'haoju.admin@example.com'], ['lin', 'lin@example.com']] as const)('示範帳號 %s 的身分種類和種子的組織相同', (key, email) => {
    const org = ACCOUNTS.find((a) => a.email === email)?.memberships[0]?.org;
    const side = ORGANIZATIONS.find((o) => o.code === org)?.side;
    expect(ACCOUNT_KINDS[key]).toBe(side === 'operator' ? 'practice' : side);
  });

  it('業者與屋主組織到案件列表，平台營運者到簡單落點頁（票的驗收條件）', () => {
    const paths = loadLandingPaths();
    expect(expectedLanding('practice', paths)).toBe('/cases');
    expect(expectedLanding('owner', paths)).toBe('/cases');
    expect(expectedLanding('operator', paths)).toBe('/home');
  });
});
