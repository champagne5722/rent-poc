import { describe, expect, it } from 'vitest';
import { MANDATE_SCOPES as STORED_SCOPES } from '../mandate-schedule';
import { MANDATE_SCOPES as ACCESS_SCOPES } from '../access/actions/rules';
import { accessScopesOfStored } from './on-behalf-facts';

// 清單存的委託範圍字串與動作表的範圍名稱不同：清單的「點交」是 handover，動作表是 inspection（MIL-212 資料段二）。
// 對應只有一處（on-behalf-facts.ts）。這個測試鎖住對應表：清單的每一項都有對應的動作表範圍，不認得的字串不放行任何動作。

describe('accessScopesOfStored：清單存的範圍字串換成動作表的範圍', () => {
  it('四項範圍各對應一個動作表的範圍，點交對應 inspection', () => {
    expect(accessScopesOfStored(['rent_collection'])).toEqual(['rent_collection']);
    expect(accessScopesOfStored(['deposit_management'])).toEqual(['deposit_management']);
    expect(accessScopesOfStored(['repair'])).toEqual(['repair']);
    expect(accessScopesOfStored(['handover'])).toEqual(['inspection']);
  });

  it('清單的每一項範圍都有對應，而且對應到的都是動作表認得的範圍', () => {
    for (const stored of STORED_SCOPES) {
      const mapped = accessScopesOfStored([stored]);
      expect(mapped, stored).toHaveLength(1);
      expect(ACCESS_SCOPES).toContain(mapped[0]);
    }
    // 動作表的四個範圍都有清單的字串可以對到：不會有動作永遠拿不到範圍
    const reachable = new Set(accessScopesOfStored([...STORED_SCOPES]));
    expect([...reachable].sort()).toEqual([...ACCESS_SCOPES].sort());
  });

  it('動作表的 inspection 不是清單的字串：清單存 inspection 不放行（拼法不同就拒絕）', () => {
    expect(accessScopesOfStored(['inspection'])).toEqual([]);
  });

  it('不認得的字串、非字串、原型鏈上的名稱：丟掉，不放行', () => {
    expect(accessScopesOfStored(['rent', 'ALL', '', 'toString', '__proto__', 'constructor', 1, null, undefined, {}, ['repair']])).toEqual([]);
  });

  it('重複的去掉，順序固定', () => {
    expect(accessScopesOfStored(['handover', 'repair', 'repair', 'rent_collection'])).toEqual(['rent_collection', 'repair', 'inspection']);
  });

  it('空清單回空陣列', () => {
    expect(accessScopesOfStored([])).toEqual([]);
  });
});
