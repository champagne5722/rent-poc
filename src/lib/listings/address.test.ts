import { describe, expect, it } from 'vitest';
import { listingAreaOf } from './address';

describe('listingAreaOf', () => {
  it('只留到路段，台換成臺', () => {
    expect(listingAreaOf('台北市大安區忠孝東路四段 100 號 5 樓')).toEqual({ city: '臺北市', district: '大安區', publicAddress: '臺北市大安區忠孝東路四段' });
    expect(listingAreaOf('新北市板橋區文化路一段 1 號')?.publicAddress).toBe('新北市板橋區文化路一段');
    expect(listingAreaOf('桃園市中壢區中正路 1 號')?.publicAddress).toBe('桃園市中壢區中正路');
    expect(listingAreaOf('臺中市西屯區台灣大道三段 99 號')?.publicAddress).toBe('臺中市西屯區臺灣大道三段');
  });
  it('沒有路名時只留縣市與區', () => {
    expect(listingAreaOf('花蓮縣吉安鄉某村 1 鄰 2 號')?.publicAddress).toBe('花蓮縣吉安鄉');
  });
  it('讀不到縣市回 null', () => {
    expect(listingAreaOf('某處')).toBeNull();
  });
});
