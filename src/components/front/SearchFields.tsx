import { PROPERTY_TYPES } from '@/lib/types';
import { RENT_MAX_OPTIONS } from '@/lib/front/search';
import { AreaFields } from './AreaFields';
import { Select } from './ui/select';

const RENT_LABEL: Record<number, string> = { 15000: '1.5 萬', 25000: '2.5 萬', 35000: '3.5 萬', 50000: '5 萬' };

export interface SearchValues {
  city?: string;
  district?: string;
  propertyType?: string;
  rentMax?: number;
}

/** 類型與月租上限兩個選單。縣市與行政區在 AreaFields。 */
export function TypeAndRentFields({ values, className, idPrefix = 'f' }: { values: SearchValues; className?: string; idPrefix?: string }) {
  return (
    <>
      <label htmlFor={`${idPrefix}-type`} className="sr-only">
        類型
      </label>
      <Select id={`${idPrefix}-type`} name="type" defaultValue={values.propertyType ?? ''} className={className}>
        <option value="">各種類型</option>
        {PROPERTY_TYPES.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </Select>
      <label htmlFor={`${idPrefix}-rent`} className="sr-only">
        月租上限
      </label>
      <Select id={`${idPrefix}-rent`} name="rent_max" defaultValue={values.rentMax === undefined ? '' : String(values.rentMax)} className={className}>
        <option value="">不限</option>
        {RENT_MAX_OPTIONS.map((n) => (
          <option key={n} value={n}>
            {RENT_LABEL[n]}以下
          </option>
        ))}
      </Select>
    </>
  );
}

/** 篩選列（搜尋結果頁）：同一頁放兩份時用 idPrefix 分開欄位的 id。四個選單直接露出，一顆外框的「看租屋」，有條件時多一個「清除篩選」。 */
export function FilterBar({ values, hasFilter, idPrefix }: { values: SearchValues; hasFilter: boolean; idPrefix?: string }) {
  return (
    <form action="/rent/search" method="get" role="search" aria-label="篩選租屋" className="grid grid-cols-2 gap-3 md:grid-cols-[repeat(4,1fr)_auto]">
      <AreaFields city={values.city} district={values.district} />
      <TypeAndRentFields values={values} idPrefix={idPrefix} />
      <div className="col-span-2 flex items-center gap-3 md:col-span-1">
        <button type="submit" className="min-h-11 flex-1 cursor-pointer rounded-control border border-border bg-background px-5 font-medium text-foreground hover:bg-accent md:flex-none">
          套用
        </button>
        {hasFilter ? (
          <a href="/rent/search" className="inline-flex min-h-11 items-center px-2 text-sm text-trust underline underline-offset-4">
            清除篩選
          </a>
        ) : null}
      </div>
    </form>
  );
}
