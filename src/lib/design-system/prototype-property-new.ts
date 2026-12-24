import type { FieldOption, FormGroupDef, FormValues } from '@/components/reui/templates/form-fields';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { buildPropertyPayload } from '@/lib/properties/editor-form';
import { parsePropertyCreateInput } from '@/lib/properties/input';
import { submitRegistration } from '@/lib/properties/register-submit';
import { PROPERTY_TYPES } from '@/lib/types';
import { PROTOTYPE_MARK, prototypeHref, prototypeShell } from './prototype-cases';
import { FORM_SITUATIONS, formSituationOf, type FormSituation } from './prototype-form-situations';

// 登錄物件的原型（#1354、ADR-0119）：表單頁的第一頁，也是之後表單頁的樣板。資料全是假的，不讀資料庫、不寫入資料。
// 依據：使用者 2026-12-23「你要做畫面先做 prototype 給我，我看好沒問題你再串接」；ADR-0119 決議 6「列表、詳情、表單各先做一頁原型」。
// 欄位、選項、預設值、規則與訊息逐字照正式頁：components/PropertyNewPage.tsx（頁）、PropertyBasicFields.tsx（基本資料）、AnchorFields.tsx（建號）。
// 送出用正式的 submitRegistration 與 buildPropertyPayload，只把 fetch 換成假的：成功與失敗的去處、訊息都是正式頁那一份。
// 縣市、鄉鎮市區與段小段是正式的段碼表（registry/section-code/seed.json）裡的真實資料，只取幾個區（整份 2 MB 不給前端匯入）。
// 確認後串接時：欄位定義（propertyFormGroups）與版型不重做，選項改讀 /api/registry/*，送出改用真的 fetch。

export const PROPERTY_NEW_PROTOTYPE_HREF = prototypeHref('/properties/new');

// ---- 假的段碼表（取自 seed.json，代號與名稱都是真的） ----

const CITIES: readonly FieldOption[] = [
  { value: 'A', label: '臺北市' },
  { value: 'F', label: '新北市' },
];
const TOWNS: Readonly<Record<string, readonly FieldOption[]>> = {
  A: [
    { value: '02', label: '大安區' },
    { value: '17', label: '信義區' },
  ],
  F: [
    { value: '14', label: '板橋區' },
    { value: '33', label: '永和區' },
  ],
};
type SectionRow = readonly [code: string, label: string, viaAlias?: true];
const SECTIONS: Readonly<Record<string, readonly SectionRow[]>> = {
  'A:02': [['0021', '龍泉 一'], ['0022', '龍泉 二'], ['0023', '龍泉 三'], ['0200', '金華 一'], ['0201', '金華 二'], ['0202', '金華 三']],
  'A:17': [['0618', '逸仙 二'], ['0619', '逸仙 三'], ['0624', '三興 一'], ['0625', '三興 二'], ['0626', '三興 三'], ['0627', '永春 一']],
  'F:14': [['0001', '忠孝'], ['0002', '仁愛'], ['0003', '信義'], ['0004', '和平'], ['0005', '重慶'], ['0006', '府中']],
  // 潭墘段的主行政區是中和區，從永和區也選得到（via_alias）
  'F:33': [['1818', '潭墘 潭墘', true], ['1816', '龜崙蘭溪洲 頂溪洲'], ['1817', '龜崙蘭溪洲 下溪洲'], ['1819', '潭墘 秀朗'], ['1820', '秀朗 虎吼口']],
};

const CITY = 'anchor.key.city';
const TOWN = 'anchor.key.town';
const SECTION = 'anchor.key.section';
const sectionsOf = (values: FormValues) => SECTIONS[`${values[CITY]}:${values[TOWN]}`] ?? [];

/** 欄位定義：照正式頁的順序、標籤、必填訊息與提示。欄位名稱是 antd Form 的欄位路徑用「.」接起來。 */
export function propertyFormGroups(): FormGroupDef[] {
  return [
    {
      id: 'basic',
      title: '基本資料',
      rows: [
        [{ kind: 'text', name: 'name', label: '物件名稱', required: '請輸入名稱', placeholder: '例：大安區溫馨兩房' }],
        [{ kind: 'text', name: 'address', label: '完整地址', required: '請輸入地址', placeholder: '例：台北市大安區和平東路二段 100 號 3 樓' }],
        [
          { kind: 'select', name: 'type', label: '型態', options: PROPERTY_TYPES.map((t) => ({ value: t, label: t })) },
          { kind: 'number', name: 'size', label: '坪數', min: 0 },
          { kind: 'number', name: 'default_rent', label: '預設租金（元/月）', min: 0, step: 1000 },
        ],
        [{ kind: 'textarea', name: 'note', label: '備註', rows: 2 }],
      ],
    },
    {
      id: 'anchor',
      title: '建號',
      rows: [
        [
          { kind: 'select', name: CITY, label: '縣市', required: '請選縣市', placeholder: '選縣市', options: CITIES, clears: [TOWN] },
          {
            kind: 'select',
            name: TOWN,
            label: '鄉鎮市區',
            required: '請選鄉鎮市區',
            placeholder: (v) => (v[CITY] ? '選鄉鎮市區' : '先選縣市'),
            disabled: (v) => !v[CITY],
            options: (v) => TOWNS[v[CITY]] ?? [],
            clears: [SECTION],
          },
          {
            kind: 'select',
            name: SECTION,
            label: '段小段',
            required: '請選段小段',
            placeholder: (v) => (v[TOWN] ? '輸入段名搜尋' : '先選鄉鎮市區'),
            disabled: (v) => !v[TOWN],
            options: (v) => sectionsOf(v).map(([code, label]) => ({ value: code, label: `${label}（${code}）` })),
            emptyText: '找不到符合的段小段，已註銷的段不會列出',
            description: (v) => (sectionsOf(v).find(([code]) => code === v[SECTION])?.[2] ? '此段跨越多個鄉鎮市區，建號登記在主行政區，系統會自動處理。' : undefined),
          },
        ],
        [
          {
            kind: 'text',
            name: 'anchor.key.buildingNo',
            label: '建號',
            required: '請填建號',
            pattern: { regex: /^(?!0+$)\d{1,5}$/, message: '建號為 1 到 5 位數字，不能全是 0' },
            description: '不足 5 碼時系統補零',
            inputMode: 'numeric',
            maxLength: 5,
            placeholder: '例：1234',
          },
          {
            kind: 'text',
            name: 'anchor.key.subNo',
            label: '分號',
            pattern: { regex: /^\d{0,3}$/, message: '分號為 1 到 3 位數字' },
            description: '沒有分號請留空',
            inputMode: 'numeric',
            maxLength: 3,
            placeholder: '例：0',
          },
        ],
        [
          { kind: 'number', name: 'anchor.latitude', label: '緯度（選填）', min: -90, max: 90, step: 0.0001, placeholder: '例：25.0330', pairedWith: { name: 'anchor.longitude', message: '座標請同時填緯度與經度' } },
          { kind: 'number', name: 'anchor.longitude', label: '經度（選填）', min: -180, max: 180, step: 0.0001, placeholder: '例：121.5654', pairedWith: { name: 'anchor.latitude', message: '座標請同時填緯度與經度' } },
        ],
      ],
    },
  ];
}

/** 一開始的值：照正式頁的 INITIAL_VALUES（預設型態是整層住家）。 */
export const INITIAL_VALUES: FormValues = { type: '整層住家' };

/** 假資料：填好的表單（送出中、送出失敗的狀況用）。 */
export const FILLED_VALUES: FormValues = {
  name: '大安區溫馨兩房',
  address: '臺北市大安區金華街 120 號 3 樓',
  type: '整層住家',
  size: '28.5',
  default_rent: '32000',
  note: '',
  [CITY]: 'A',
  [TOWN]: '02',
  [SECTION]: '0201',
  'anchor.key.buildingNo': '1234',
  'anchor.key.subNo': '',
  'anchor.latitude': '',
  'anchor.longitude': '',
};

const NUMBERS = new Set(['size', 'default_rent', 'anchor.latitude', 'anchor.longitude']);

/** 表單的值換成正式頁 antd Form 送出的形狀（巢狀、數字欄位是數字、沒填是 null），再交給正式的 buildPropertyPayload。 */
export function propertyPayload(values: FormValues): Record<string, unknown> {
  const nested: Record<string, unknown> = {};
  for (const [path, raw] of Object.entries(values)) {
    const value = NUMBERS.has(path) ? (raw.trim() === '' ? null : Number(raw)) : raw;
    const keys = path.split('.');
    let node = nested;
    for (const key of keys.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>;
    node[keys[keys.length - 1]] = value;
  }
  return buildPropertyPayload('new', nested);
}

/**
 * 假的伺服端擋下登錄時回的原因：正式後端的檢查（POST /api/properties 用的 parsePropertyCreateInput）對空的請求本文回的那一句。
 * 用正式的函式取得，不另寫文字；畫面照正式頁（register-submit.ts）顯示後端的原文。
 */
export const SERVER_REJECTION: string = (() => {
  const parsed = parsePropertyCreateInput({});
  return parsed.ok ? '' : parsed.error;
})();

/** 原型的「伺服器」：成功時回一份新的登錄申請，失敗時回 400 和後端的原因（正式頁顯示那一句，已填的內容保留）。 */
const fakeFetch = (outcome: 'ok' | 'fail'): typeof fetch =>
  (async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (outcome === 'fail') return new Response(JSON.stringify({ error: SERVER_REJECTION }), { status: 400 });
    return new Response(JSON.stringify({ data: { id: 'prototype-registration', verification_status: 'pending_verification' } }), { status: 201 });
  }) as typeof fetch;

/** 送出：正式的 submitRegistration，結果的去處換成原型裡的同一個網址。 */
export async function submitPrototypeRegistration(values: FormValues, outcome: 'ok' | 'fail') {
  const result = await submitRegistration(propertyPayload(values), fakeFetch(outcome));
  if (result.kind === 'submitted' || result.kind === 'existing') return { kind: 'done' as const, href: prototypeHref(result.href) };
  return { kind: 'failed' as const, message: result.message };
}

// ---- 原型的狀況與頁面 ----

export const PROPERTY_NEW_SITUATIONS: readonly FormSituation[] = FORM_SITUATIONS.map((s) => s.id);

const TITLE = '登錄物件';
/** 沒有權限時的原因：正式頁 app/properties/new/page.tsx 的 NoAccess。 */
const FORBIDDEN_TEXT = `目前的身分沒有登錄物件的權限。請從左上角切換身分，或回到${NAV_LABEL.properties}。`;
/** 離開前的確認。正式頁沒有這一步（新加的字，回報列出）。 */
const LEAVE = { title: '確定離開這一頁？', description: '填寫的內容還沒有送出，離開後不會保留。', confirm: '離開', cancel: '繼續填寫' };

export function propertyNewPrototype(param?: string | string[]): PrototypeTemplateProps {
  const current = formSituationOf(param);
  const filled = current === 'submitting' || current === 'failed';
  const list = prototypeHref('/properties');
  return {
    title: TITLE,
    mark: PROTOTYPE_MARK,
    shell: prototypeShell('properties'),
    parent: { label: NAV_LABEL.properties, href: list },
    situations: { label: '切換要看的狀況', current, options: FORM_SITUATIONS.map((s) => ({ ...s, href: s.id === 'normal' ? PROPERTY_NEW_PROTOTYPE_HREF : `${PROPERTY_NEW_PROTOTYPE_HREF}?state=${s.id}` })) },
    form: {
      idPrefix: 'property-new',
      groups: propertyFormGroups(),
      initialValues: filled ? FILLED_VALUES : INITIAL_VALUES,
      pristineValues: INITIAL_VALUES,
      // 送出失敗的狀況：再送一次也失敗，看得到原因與保留的內容
      submit: { label: '送出登錄申請', run: (values) => submitPrototypeRegistration(values, current === 'failed' ? 'fail' : 'ok') },
      cancel: { label: '取消', href: list },
      leave: LEAVE,
      start: current === 'invalid' ? { showErrors: true } : current === 'submitting' ? { submitting: true } : current === 'failed' ? { failure: SERVER_REJECTION } : {},
      unavailable: current === 'forbidden' ? FORBIDDEN_TEXT : undefined,
    },
  };
}
