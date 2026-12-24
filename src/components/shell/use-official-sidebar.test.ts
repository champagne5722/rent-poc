import { describe, expect, it, vi } from 'vitest';
import { adminMenuFor } from '@/lib/nav';
import { officialSidebar } from '@/lib/design-system/official-sidebar';
import type { IdentityItem, IdentityList } from './shell-data';
import { identitySwitcher } from './use-official-sidebar';

// 正式頁的官方外框的身分切換（#1392）：和後台外框（AdminSidebar 的 OrganizationMenu）同一份資料（shell-data 的 useIdentities）與同一個切換動作。
// 只有一種身分時不顯示切換，和後台外框相同。

const practice: IdentityItem = { kind: 'practice', label: '甲管理公司', orgId: 'org-1' };
const owner: IdentityItem = { kind: 'owner', label: '王小明', orgId: 'org-2' };

describe('官方外框的身分切換', () => {
  it('兩種以上身分：列出每一種，名稱和後台外框相同，標出目前的身分', () => {
    const list: IdentityList = { current: practice, options: [practice, owner] };
    const switcher = identitySwitcher(list, false, () => undefined);
    expect(switcher?.options).toEqual([
      { key: 'practice-org-1', label: '甲管理公司（經理人）', current: true },
      { key: 'owner-org-2', label: '王小明（屋主）', current: false },
    ]);
    expect(switcher?.busy).toBe(false);
  });

  it('選一個身分：交給後台外框同一個切換動作（choose），帶的是那一個身分；不認得的不切換', () => {
    const choose = vi.fn();
    const switcher = identitySwitcher({ current: practice, options: [practice, owner] }, false, choose);
    switcher?.onSelect('owner-org-2');
    expect(choose).toHaveBeenCalledWith(owner);
    switcher?.onSelect('owner-org-9');
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it('切換進行中：標成忙碌', () => {
    expect(identitySwitcher({ current: practice, options: [practice, owner] }, true, () => undefined)?.busy).toBe(true);
  });

  it('只有一種身分，或還沒讀到：沒有切換', () => {
    expect(identitySwitcher({ current: practice, options: [practice] }, false, () => undefined)).toBeUndefined();
    expect(identitySwitcher(null, false, () => undefined)).toBeUndefined();
  });

  it('切換後選單跟著身分變：屋主與經理人各是自己的真實選單', () => {
    const menuOf = (identity: IdentityItem) => officialSidebar({ pathname: '/cases', identity, account: { displayName: null, orgName: null } }).sidebar.menu;
    expect(menuOf(owner).groups[0].items).toEqual(adminMenuFor('owner').top);
    expect(menuOf(practice).groups[0].items).toEqual(adminMenuFor('practice').top);
    expect(menuOf(owner)).not.toEqual(menuOf(practice));
  });
});
