import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import { contractTypeDefinition } from '@/lib/contract-types';
import type { LettingMandateContractFields } from '@/lib/types';
import { lettingFormValuesOf, mergeLettingFormValues } from './letting-form';

const base = { ...(contractTypeDefinition('letting_mandate').initialFields({ property: null, landlord: { name: '林屋主', email: 'owner@example.com' } } as never) as LettingMandateContractFields), mandataryName: '丙丁不動產經紀有限公司' };

describe('委託租賃契約的表單值（#855）', () => {
  it('填完存回再載入，內容相同', () => {
    const filled = mergeLettingFormValues(base, {
      termStart: dayjs('2027-01-01'),
      termEnd: dayjs('2027-06-30'),
      rent: 30000,
      collectEvery: { count: 1, unit: 'month' },
      hasParking: true,
      parking: { number: '12' },
      hasKeyMoney: false,
      condition: { kind: 'tenanted', tenantName: '王租客', tenancyEnd: dayjs('2027-03-31') },
      equipment: [{ name: '冷氣', quantity: 2 }],
    });
    expect(filled).toMatchObject({ termStart: '2027-01-01', termEnd: '2027-06-30', rent: 30000, collectEvery: { count: 1, unit: 'month' }, keyMoney: null, equipment: [{ name: '冷氣', quantity: 2 }] });
    expect(filled.parking?.number).toBe('12');
    expect(filled.condition.tenancyEnd).toBe('2027-03-31');
    expect(mergeLettingFormValues(base, lettingFormValuesOf(filled))).toEqual(filled);
  });

  it('關掉車位與押租金：清成沒有', () => {
    const on = mergeLettingFormValues(base, { hasParking: true, parking: { number: '1' }, hasKeyMoney: true, keyMoney: { amount: 1000, extraRent: true } });
    const off = mergeLettingFormValues(on, { hasParking: false, hasKeyMoney: false });
    expect({ parking: off.parking, keyMoney: off.keyMoney }).toEqual({ parking: null, keyMoney: null });
  });

  it('業者與經紀人的登記資料不收表單的值', () => {
    const next = mergeLettingFormValues(base, { mandataryName: '別家公司', mandatary: { taxId: '00000000', phone: '02-1234' }, broker: { name: '別人', certificateNo: 'X' } });
    expect(next.mandataryName).toBe('丙丁不動產經紀有限公司');
    expect(next.mandatary).toMatchObject({ taxId: base.mandatary.taxId, phone: '02-1234' });
    expect(next.broker).toMatchObject({ name: base.broker.name, certificateNo: base.broker.certificateNo });
  });
});
