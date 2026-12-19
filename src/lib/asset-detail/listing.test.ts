import { describe, expect, it } from 'vitest';
import type { ListingEligibility } from '../case-model';
import { LISTING_BLOCKED_MESSAGE } from '../listings/display';
import type { Listing } from '../listings/repository';
import { assetListingView } from './listing';

// 資產詳情的刊登區（#965）：誰能建立、修改、發布，不能時寫原因。判斷只用既有的刊登資格與權限，不另立規則。

const PLACE = { area: '臺北市大安區', suggestion: null };
const ELIGIBLE: ListingEligibility = { eligible: true, basis: 'owner', caseId: null, requiresDesignatedBroker: false };
const draft = { id: 'L1', status: 'draft' } as Listing;
const view = (over: Partial<Parameters<typeof assetListingView>[0]> = {}) =>
  assetListingView({ propertyId: 'P1', listing: null, eligibility: ELIGIBLE, canManage: true, brokers: [], place: PLACE, ...over });

describe('資產詳情的刊登區', () => {
  it('有刊登權、角色能管理：能建立、修改、發布、移除照片，沒有原因', () => {
    expect(view()).toMatchObject({ propertyId: 'P1', listing: null, canEdit: true, canPublish: true, canRemovePhotos: true, blockedReason: null, brokers: null });
  });

  it('包租或委託租賃案件還沒生效：寫原因，不給建立與發布', () => {
    const v = view({ eligibility: { eligible: false, reason: 'no_listing_right' } });
    expect(v).toMatchObject({ canEdit: false, canPublish: false, blockedReason: LISTING_BLOCKED_MESSAGE.no_listing_right });
    expect(v.blockedReason).toContain('包租案件或委託租賃案件生效後，才能刊登');
  });

  it.each([
    ['archived', '物件已封存，不能刊登'],
    ['property_not_verified', '物件的所有權通過核對後才能刊登'],
  ] as const)('%s：寫原因，不給建立、修改與發布', (reason, text) => {
    expect(view({ eligibility: { eligible: false, reason } })).toMatchObject({ canEdit: false, canPublish: false, blockedReason: text });
  });

  it('租賃單位已有簽署中或生效中的租約：草稿還能建立與修改（和 API 一致），但不能發布，寫原因', () => {
    expect(view({ eligibility: { eligible: false, reason: 'unit_leased' }, listing: draft })).toMatchObject({ canEdit: true, canPublish: false, blockedReason: LISTING_BLOCKED_MESSAGE.unit_leased });
  });

  it('角色沒有管理權限：只能看，寫原因；有權限但有別的原因時，寫刊登資格的原因', () => {
    expect(view({ canManage: false })).toMatchObject({ canEdit: false, canPublish: false, canRemovePhotos: false, blockedReason: '你的角色不能建立或修改刊登，只能查看' });
    expect(view({ canManage: false, eligibility: { eligible: false, reason: 'archived' } }).blockedReason).toBe('物件已封存，不能刊登');
  });

  it('不能刊登時，照片仍然能移除（照片可能還公開著，ADR-0114 決議 4）', () => {
    expect(view({ eligibility: { eligible: false, reason: 'archived' }, listing: draft }).canRemovePhotos).toBe(true);
  });

  it('經紀業者的委託租賃：發布時要指定經紀人，候選人一併帶出', () => {
    const brokers = [{ employmentId: 'E1', name: '王經紀' }];
    expect(view({ eligibility: { ...ELIGIBLE, requiresDesignatedBroker: true }, brokers }).brokers).toEqual(brokers);
    expect(view({ eligibility: { eligible: false, reason: 'no_listing_right' }, brokers }).brokers).toBeNull();
  });
});
