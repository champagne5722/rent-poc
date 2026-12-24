import { describe, expect, it } from 'vitest';
import { trustDescriptionItems } from './trust';

// #1273：唯讀成員的回應沒有關係人欄位時，整列不顯示。欄位存在但空白，照舊顯示「—」。

const full = { registered_owner: '某某銀行', related_parties: '王小明', registration_status: '已登記', lease_clause: '得出租' };
const labels = (items: ReturnType<typeof trustDescriptionItems>) => items.map((i) => i.label);

describe('trustDescriptionItems', () => {
  it('回應沒有關係人欄位時，整列不顯示', () => {
    const withoutParties: Partial<typeof full> = { ...full };
    delete withoutParties.related_parties;
    const items = trustDescriptionItems(withoutParties);
    expect(labels(items).some((l) => l.includes('關係人'))).toBe(false);
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.children)).toEqual(['某某銀行', '已登記', '得出租']);
  });

  it.each([['空字串', ''], ['null', null]])('關係人欄位是%s時，照舊顯示這一列，值寫「—」', (_name, value) => {
    const items = trustDescriptionItems({ ...full, related_parties: value as string });
    const row = items.find((i) => i.label.includes('關係人'));
    expect(row?.children).toBe('—');
    expect(items).toHaveLength(4);
  });

  it('關係人欄位有值時，照舊顯示這一列與它的值', () => {
    const items = trustDescriptionItems(full);
    expect(items.find((i) => i.label.includes('關係人'))?.children).toBe('王小明');
    expect(items).toHaveLength(4);
  });

  it('登記名義人是空字串時（唯讀成員在核對有結果前，#1272），這一列的值寫「—」', () => {
    const items = trustDescriptionItems({ registered_owner: '', registration_status: '已登記', lease_clause: '得出租' });
    expect(items.map((i) => i.children)).toEqual(['—', '已登記', '得出租']);
  });

  it('沒有信託登記時不顯示任何一列', () => {
    expect(trustDescriptionItems(null)).toEqual([]);
    expect(trustDescriptionItems(undefined)).toEqual([]);
  });
});
