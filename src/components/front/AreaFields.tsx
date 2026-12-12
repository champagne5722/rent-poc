'use client';

import { useId, useState } from 'react';
import { AREAS } from '@/lib/front/search';
import { Select } from './ui/select';

// 縣市與行政區兩個選單：換縣市時，行政區的選項跟著換。表單用 GET，欄位名稱是 city 與 district。
// 用 label 包住 sr-only 文字，讓句子式搜尋與篩選列共用。
export function AreaFields({ city: initialCity = '', district: initialDistrict = '', className }: { city?: string; district?: string; className?: string }) {
  const [city, setCity] = useState(initialCity);
  const [district, setDistrict] = useState(initialDistrict);
  const id = useId();
  const districts = AREAS[city] ?? [];
  return (
    <>
      <label htmlFor={`${id}-city`} className="sr-only">
        縣市
      </label>
      <Select
        id={`${id}-city`}
        name="city"
        value={city}
        className={className}
        onChange={(e) => {
          setCity(e.target.value);
          setDistrict('');
        }}
      >
        <option value="">雙北各縣市</option>
        {Object.keys(AREAS).map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </Select>
      <label htmlFor={`${id}-district`} className="sr-only">
        行政區
      </label>
      <Select id={`${id}-district`} name="district" value={district} className={className} disabled={!city} onChange={(e) => setDistrict(e.target.value)}>
        <option value="">各行政區</option>
        {districts.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
      </Select>
    </>
  );
}
