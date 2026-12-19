import { describe, expect, it } from 'vitest';
import { errorProps } from './field-error';
import { listingErrorFields } from './asset-detail/listing-error';

describe('errorProps', () => {
  it('有錯誤的欄位：aria-invalid 與 aria-describedby 指向錯誤訊息', () => {
    expect(errorProps(true, 'err-1')).toEqual({ 'aria-invalid': true, 'aria-describedby': 'err-1' });
  });
  it('沒有錯誤：不加屬性', () => {
    expect(errorProps(false, 'err-1')).toEqual({});
  });
});

describe('listingErrorFields：API 的錯誤訊息對到哪些欄位（#965）', () => {
  it.each([
    ['標題必填，60 字以內', ['title']],
    ['租金必須是正整數', ['rent']],
    ['押金不得超過兩個月租金', ['deposit']],
    ['管理費必須是 0 以上的整數', ['fee']],
    ['可入住日的格式不對', ['from']],
    ['屋齡必須是 0 到 200 的整數', ['age']],
    ['法定用途 40 字以內', ['use']],
    ['位置必須在臺灣與離島內', ['location']],
    ['說明 2000 字以內', ['description']],
    ['刊登不得含「不可設籍」（租賃住宅市場發展及管理條例第 13 條）', ['title', 'description']],
  ])('%s', (message, fields) => {
    expect(listingErrorFields(message)).toEqual(fields);
  });
  it('對不到欄位的錯誤（物件層級）不標任何欄位', () => {
    expect(listingErrorFields('這個物件是經申請持有的。包租案件或委託租賃案件生效後，才能刊登')).toEqual([]);
  });
});
