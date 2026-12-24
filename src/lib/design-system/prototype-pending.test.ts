import { describe, expect, it } from 'vitest';
import { CASES_PROTOTYPE_HREF, prototypeHref } from './prototype-cases';
import { pendingPrototype } from './prototype-pending';

// 還沒做原型的頁（#1354）：寫明尚未製作，給一條回去的路，網址留在原型裡。

describe('還沒做原型的頁', () => {
  it('登錄物件送出後到登錄申請：寫正式頁的結果「已送出登錄申請」與尚未製作', () => {
    const view = pendingPrototype(['registrations', 'prototype-registration']);
    expect(view.title).toBe('登錄申請');
    expect(view.pending).toMatchObject({ title: '登錄申請頁尚未製作', description: '登錄物件確認之後，才做這一頁。', result: '已送出登錄申請', back: { label: '返回不動產', href: prototypeHref('/properties') } });
  });

  it('不動產列表（登錄物件的取消與麵包屑）回到登錄物件', () => {
    expect(pendingPrototype(['properties']).pending).toMatchObject({ title: '不動產頁尚未製作', back: { href: prototypeHref('/properties/new') } });
  });

  it('新增案件被擋下時的去處（物件、申請、執業主體）回到案件列表', () => {
    for (const path of [['properties', 'asset-6'], ['requests'], ['practice']]) {
      const view = pendingPrototype(path);
      expect(view.pending?.back.href, path.join('/')).toBe(CASES_PROTOTYPE_HREF);
      expect(view.pending?.result, path.join('/')).toBeUndefined();
    }
    expect(pendingPrototype(['requests']).pending?.title).toBe('申請頁尚未製作');
  });

  it('不認得的網址也寫明尚未製作，回到案件列表', () => {
    expect(pendingPrototype(['x', 'y']).pending).toMatchObject({ title: '這一頁尚未製作', back: { href: CASES_PROTOTYPE_HREF } });
  });

  it('側欄選到的項目連到原型自己', () => {
    const shell = pendingPrototype(['registrations', 'r']).shell;
    const item = shell.menu.groups.flatMap((g) => g.items).find((i) => i.key === shell.selected);
    expect(shell.selected).toBe('properties');
    expect(item?.href).toBe(prototypeHref('/properties'));
  });
});
