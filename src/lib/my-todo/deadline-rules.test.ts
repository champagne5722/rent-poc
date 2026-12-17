import { describe, expect, it } from 'vitest';
import {
  DEADLINE_RULES,
  NO_DAYS_STATUTORY_KEYS,
  effectiveDefaultDays,
  getRule,
  hasDeadline,
  type DeadlineRule,
} from './deadline-rules';

describe('規則表：法定列', () => {
  const statutory = DEADLINE_RULES.filter((r) => r.origin === 'statutory');

  it('調研的法定 14 列都在；非法定 8 列都在（N-7 拆成回應與排定兩列，共 9 筆）', () => {
    expect(statutory).toHaveLength(14);
    expect(DEADLINE_RULES.filter((r) => r.origin === 'org-default')).toHaveLength(9);
  });

  it('每一列法定都附至少一條條文依據', () => {
    for (const r of statutory) {
      if (r.origin !== 'statutory') continue;
      expect(r.legalBasis.length, r.key).toBeGreaterThan(0);
      for (const b of r.legalBasis) expect(b.trim(), r.key).not.toBe('');
    }
  });

  it('沒有日數的法定義務正好 4 種：明示不續、結算點交、返還押金、修繕催告', () => {
    expect([...NO_DAYS_STATUTORY_KEYS].sort()).toEqual(
      ['deposit-return', 'handover-settlement', 'non-renewal-notice', 'repair-demand'].sort(),
    );
    for (const k of NO_DAYS_STATUTORY_KEYS) {
      const r = getRule(k);
      expect(r.origin).toBe('statutory');
      expect(hasDeadline(r)).toBe(false);
    }
  });

  it('欠租門檻是條件，不是截止日', () => {
    expect(hasDeadline(getRule('rent-arrears-termination-threshold'))).toBe(false);
  });

  it('法定的天數與月數照調研', () => {
    const period = (k: Parameters<typeof getRule>[0]) => {
      const d = getRule(k).deadline;
      return d.kind === 'period' ? `${d.bound}:${d.value}${d.unit}` : 'none';
    };
    expect(period('review-period')).toBe('min:3day');
    expect(period('collected-funds-handover')).toBe('max:30day');
    expect(period('sublease-notify-lessor')).toBe('exact:30day');
    expect(period('provide-info-to-authority')).toBe('exact:30day');
    expect(period('terminate-for-cause-by-lessor')).toBe('exact:30day');
    expect(period('terminate-for-rebuilding')).toBe('exact:3month');
    expect(period('terminate-for-cause-by-tenant')).toBe('exact:30day');
    expect(period('terminate-at-will')).toBe('min:1month');
    expect(period('notify-subtenant-on-master-lease-end')).toBe('exact:5day');
  });

  it('向主管機關提供資訊預設不進待辦', () => {
    expect(getRule('provide-info-to-authority').defaultOnList).toBe(false);
  });
});

describe('規則表：非法定預設值', () => {
  const defaults = DEADLINE_RULES.filter((r) => r.origin === 'org-default');

  it('由組織設定，沒有條文依據欄位，標籤與說明都不得寫成「法定」', () => {
    for (const r of defaults) {
      if (r.origin !== 'org-default') continue;
      expect(r.configurableByOrg, r.key).toBe(true);
      expect('legalBasis' in r, r.key).toBe(false);
      expect(r.label, r.key).not.toContain('法定');
      expect(r.originLabel, r.key).not.toContain('法定');
    }
  });

  it('預設天數照調研', () => {
    const days = (k: Parameters<typeof getRule>[0]) => effectiveDefaultDays(getRule(k));
    expect(days('rent-demand-period')).toBe(7);
    expect(days('rent-grace')).toBe(3);
    expect(days('lease-expiring')).toBe(60);
    expect(days('deposit-settlement-internal')).toBe(7);
    expect(days('signing-pending')).toBe(7);
    expect(days('move-in-handover')).toBe(0);
    expect(days('repair-respond')).toBe(3);
    expect(days('repair-schedule')).toBe(7);
    expect(days('handover-demand-period')).toBe(7);
  });

  it('組織設定優先於預設值；對法定列沒有作用', () => {
    expect(effectiveDefaultDays(getRule('rent-grace'), { 'rent-grace': 5 })).toBe(5);
    expect(effectiveDefaultDays(getRule('review-period'), { 'review-period': 1 } as never)).toBeNull();
  });

  it('組織設定不是非負整數時拒絕', () => {
    expect(() => effectiveDefaultDays(getRule('rent-grace'), { 'rent-grace': -1 })).toThrow();
    expect(() => effectiveDefaultDays(getRule('rent-grace'), { 'rent-grace': 1.5 })).toThrow();
  });
});

describe('規則表：鍵', () => {
  it('鍵不重複', () => {
    const keys = DEADLINE_RULES.map((r: DeadlineRule) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
