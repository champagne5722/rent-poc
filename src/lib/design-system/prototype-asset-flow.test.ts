import { describe, expect, it } from 'vitest';
import { formErrors } from '@/components/reui/templates/form-fields';
import { FIXTURE_WORLD, arrangeDefaults, arrangeGroups, flowInputOf } from './prototype-asset-flow';
import { addAsset, assetOf, assetUse, blockedReason, chooseParty, completeSigning, effectBlocked, finish, flowOf, registerSelf, sendToSign, stageOf, startFlow, takeEffect, unitUse, type FlowInput, type World } from './prototype-asset-flow-model';

// 資產流動原型的規則：單位的狀態只看紀錄，資產的「使用」由單位往回推。

const house = () => assetOf(FIXTURE_WORLD, 'house')!;
const rent = (patch: Partial<FlowInput> = {}): FlowInput => ({ kind: 'rent', assetId: 'house', unitIds: ['house-u2'], way: 'listing', amount: 20000, deposit: 40000, from: '2027-01-01', to: '2027-12-31', ...patch });
const sign = (world: World, id: string) => completeSigning(sendToSign(world, id), id);
const useOf = (world: World, id: string) => assetUse(world, assetOf(world, id)!).label;

describe('單位與資產的使用', () => {
  it('剛建好的資產是空置，沒有紀錄時不寫天數', () => {
    const { world, id } = addAsset(FIXTURE_WORLD, { name: '測試', address: '測試', units: ['1 樓', '2 樓'] });
    expect(useOf(world, id)).toBe('空置');
    expect(unitUse(world, `${id}-u1`)).toMatchObject({ state: 'idle', idleDays: undefined });
  });

  it('空置天數從還屋日算，之後公開刊登不會重新計算', () => {
    expect(unitUse(FIXTURE_WORLD, 'house-u4').idleDays).toBe(25);
    const { world } = startFlow(FIXTURE_WORLD, rent({ unitIds: ['house-u4'] }));
    expect(unitUse(world, 'house-u4').idleDays).toBe(25);
  });

  it('從來沒有人用過的單位，從公開刊登那天算', () => {
    expect(unitUse(FIXTURE_WORLD, 'rooms-u3').idleDays).toBe(16);
  });

  it('選定對方才有案件，點交入住後單位才變成出租中，還屋後變成空置', () => {
    const { world, id } = startFlow(FIXTURE_WORLD, rent());
    expect(flowOf(world, id)?.caseAt).toBeUndefined();
    const chosen = chooseParty(world, id, '林志豪');
    expect(flowOf(chosen, id)?.caseAt).toBe('2026-12-26');
    const waiting = sign(chosen, id);
    expect(unitUse(waiting, 'house-u2').state).toBe('idle');
    const living = takeEffect(waiting, id);
    expect(living.today).toBe('2027-01-01');
    expect(useOf(living, 'house')).toBe('部分出租 1/4');
    const back = finish(living, id);
    expect(unitUse(back, 'house-u2')).toMatchObject({ state: 'idle', idleDays: 0 });
  });

  it('自住的單位可以直接招租，點交入住時自住在前一天結束，還屋後不會自動變回自住', () => {
    const { world, id } = startFlow(FIXTURE_WORLD, rent({ unitIds: ['house-u1'], way: 'direct', counterpart: '蔡宜庭' }));
    expect(unitUse(world, 'house-u1').state).toBe('self');
    const living = takeEffect(sign(world, id), id);
    expect(living.selfUses.find((s) => s.unitId === 'house-u1')?.to).toBe('2026-12-31');
    expect(unitUse(finish(living, id), 'house-u1').state).toBe('idle');
  });

  it('一份合約可以選全部單位', () => {
    const { world, id } = startFlow(FIXTURE_WORLD, rent({ unitIds: house().units.map((u) => u.id), way: 'direct', counterpart: '蔡宜庭' }));
    expect(useOf(takeEffect(sign(world, id), id), 'house')).toBe('出租中');
  });

  it('登記自住沒有案件，做完單位就是自住', () => {
    const world = registerSelf(FIXTURE_WORLD, ['house-u2'], '2026-12-26');
    expect(useOf(world, 'house')).toBe('部分自住 2/4');
    expect(world.flows).toBe(FIXTURE_WORLD.flows);
  });
});

describe('出售', () => {
  it('過戶後換人持有，已經點交入住的合約繼續', () => {
    const { world, id } = startFlow(FIXTURE_WORLD, { kind: 'sell', assetId: 'rooms', unitIds: [], way: 'direct', counterpart: '張家豪', amount: 1, from: '2027-01-10' });
    const signed = sign(world, id);
    expect(stageOf(flowOf(signed, 'flow-5')!)).toBe('stopped');
    const moved = takeEffect(signed, id);
    expect(assetOf(moved, 'rooms')).toMatchObject({ holder: '張家豪', transferredAt: '2027-01-10' });
    expect(unitUse(moved, 'rooms-u1').state).toBe('rented');
  });

  it('同一間房可以同時出售又招租', () => {
    expect(blockedReason(FIXTURE_WORLD, assetOf(FIXTURE_WORLD, 'studio')!, 'rent', 'studio-u1')).toBeNull();
  });
});

describe('不能安排的原因', () => {
  const reason = (unitId: string, assetId = 'rooms') => blockedReason(FIXTURE_WORLD, assetOf(FIXTURE_WORLD, assetId)!, 'rent', unitId);
  it('合約離到期超過 90 天不能找下一位，90 天內可以', () => {
    expect(reason('rooms-u1')).toBe('出租中，到 2027-10-31。2027-08-02 起可以找下一位');
    expect(reason('flat-u1', 'flat')).toBeNull();
  });
  it('同一個單位同時只有一筆招租', () => expect(reason('rooms-u3')).toBe('已經有一筆出租（招租中）'));
  it('前一位還沒還屋時不能記錄下一位入住', () => {
    const { world, id } = startFlow(FIXTURE_WORLD, rent({ assetId: 'flat', unitIds: ['flat-u1'], way: 'direct', counterpart: '蔡宜庭', from: '2027-03-01' }));
    expect(effectBlocked(world, flowOf(sign(world, id), id)!)).toContain('還沒點交還屋');
  });
});

describe('安排資產的表單', () => {
  const errors = (values: Record<string, string>, assetId = 'house') => {
    const asset = assetOf(FIXTURE_WORLD, assetId)!;
    return formErrors(arrangeGroups(FIXTURE_WORLD, asset), { ...arrangeDefaults(FIXTURE_WORLD, asset), ...values });
  };
  it('出售不用選單位，登記自住不用找對方', () => {
    expect(errors({ action: 'sell', way: 'listing', price: '1000' })).toEqual({});
    expect(errors({ action: 'self', units: 'house-u2' })).toEqual({});
  });
  it('押金不能超過兩個月租金', () => {
    expect(errors({ action: 'rent', units: 'house-u2', way: 'listing', rent: '10000', deposit: '20001' })).toEqual({ deposit: '押金不能超過兩個月租金' });
  });
  it('已經有承租人時要填姓名，並跳過刊登', () => {
    const values = { action: 'rent', units: 'house-u2', way: 'direct', rent: '10000', deposit: '20000' };
    expect(errors(values)).toEqual({ party: '請填對方姓名' });
    expect(flowInputOf(house(), { ...values, party: '蔡宜庭', from: '2027-01-01', to: '2027-12-31' })).toMatchObject({ way: 'direct', counterpart: '蔡宜庭', unitIds: ['house-u2'] });
  });
  it('只有一個單位而且已經在出售時，選出售會擋下', () => expect(errors({ action: 'sell', way: 'listing', price: '1' }, 'studio').action).toContain('已經有一筆出售'));
});
