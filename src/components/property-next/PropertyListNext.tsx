'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Building2,
  ChevronRight,
  CircleCheck,
  FileInput,
  Home,
  LayoutList,
  ListFilter,
  Maximize2,
  Plus,
  Search,
  SlidersHorizontal,
  Tag,
  X,
} from 'lucide-react';
import PropertyEditorModal from '@/components/PropertyEditorModal';
import { Filters, createFilterQuery, flattenFilterRules, type FilterField, type FilterQuery } from '@/components/reui/filters/filters';
import { Button } from '@/components/reui/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/ui/collapsible';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/reui/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/reui/ui/sheet';
import { Switch } from '@/components/reui/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/ui/toggle-group';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { NAV_LABEL } from '@/lib/nav/labels';
import { anchorSummary } from '@/lib/properties/anchor-display';
import { representativeUnit, type ListedPropertyStage } from '@/lib/properties/group-list';
import {
  applyListView,
  DEFAULT_LIST_DISPLAY,
  GROUP_LABEL,
  LIST_VIEWS,
  ORDER_LABEL,
  parseListDisplay,
  PROP_LABEL,
  PROPERTY_TYPES,
  rentSummary,
  sectionsOf,
  SOURCE_KEYS,
  sourceKey,
  sourceLabel,
  stageLabel,
  VIEW_LABEL,
  viewCounts,
  type ListDisplay,
  type ListGroupBy,
  type ListOrder,
  type ListProp,
  type ListView,
} from '@/lib/properties/list-view';
import { PROPERTIES_EMPTY_TEXT, REGISTER_PROPERTY_HREF, REGISTRATIONS_TAB_HREF } from '@/lib/properties/registration-display';
import { sourceTagText } from '@/lib/properties/source-display';
import type { EquipmentVocabularyItem, PropertyGroup, PropertyGroupUnit } from '@/lib/types';
import PropertyPeek from './PropertyPeek';
import StageIcon from './StageIcon';

// 物件列表新版（#778）：後台從 antd 換成 shadcn/ui 加 ReUI 的試做頁，操作方式比照 Linear 的議題列表。
// - 頁首：標題、快速檢視（全部／已成立／所有權登記已變更）、篩選、顯示面板，建立動作「登錄物件」在右側（backoffice-ui 規則 6）。
// - 篩選是標籤：每一條條件是一個標籤，能改條件、改值、移除。條件為空時不佔版面。
// - 顯示面板：分組、排序、是否列出租賃單位與已封存、顯示哪些欄位。設定存在瀏覽器，下次打開照舊。
// - 點一列開右側的詳情面板，列表保持可見，點別列直接換內容。完整頁仍在 /properties/[id]。
// 元件一律取自 ReUI（src/components/reui），這裡只排版，不自己寫元件。資料由 server component 載入後傳進來。

export interface PropertyListNextProps {
  groups: PropertyGroup[];
  registrationCount: number;
  vocabulary: EquipmentVocabularyItem[];
  canRegister: boolean;
}

const DISPLAY_KEY = 'rent-poc:properties:display';
const VIEW_KEY = 'rent-poc:properties:view';

const FILTER_LABELS = {
  addFilter: '篩選', searchFields: '搜尋欄位…', searchOperators: '搜尋條件…', searchOptions: '搜尋…', clearAll: '清除全部', clear: '清除', apply: '套用',
  back: '上一步', empty: '沒有結果', remove: '移除', duplicate: '複製', negate: '反轉條件', filtersLabel: '篩選', valuePlaceholder: '輸入文字…', selectPlaceholder: '選擇…',
  noValue: '未選', selectCondition: '選擇條件', incomplete: '條件未完成', fieldsLabel: '欄位', itemCount: (n: number) => `${n} 項`, resultsAnnouncement: (n: number) => `${n} 個結果`,
  where: '條件', and: '且', or: '或',
};
const OPERATOR_LABELS = { is_any_of: '是', is_none_of: '不是', contains: '包含', not_contains: '不包含' };
const SELECT_OPERATORS = [
  { value: 'is_any_of', label: '是', arity: 'many' as const, inverse: 'is_none_of' },
  { value: 'is_none_of', label: '不是', arity: 'many' as const, inverse: 'is_any_of' },
];
const TEXT_OPERATORS = [
  { value: 'contains', label: '包含', inverse: 'not_contains' },
  { value: 'not_contains', label: '不包含', inverse: 'contains' },
];

function Pill({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{children}</span>;
}

export default function PropertyListNext({ groups, registrationCount, vocabulary, canRegister }: PropertyListNextProps) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const refresh = () => startRefresh(() => router.refresh());

  const [view, setView] = useState<ListView>('all');
  const [display, setDisplay] = useState<ListDisplay>(DEFAULT_LIST_DISPLAY);
  const [query, setQuery] = useState<FilterQuery>(() => createFilterQuery());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<PropertyGroupUnit | null>(null);

  // 顯示設定與快速檢視存在瀏覽器。server 端沒有 localStorage，載入後才讀，避免 hydration 不一致
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 只在掛載時讀一次瀏覽器的設定
    setDisplay(parseListDisplay(localStorage.getItem(DISPLAY_KEY)));
    const savedView = localStorage.getItem(VIEW_KEY) as ListView | null;
    if (savedView && LIST_VIEWS.includes(savedView)) setView(savedView);
  }, []);
  const patchDisplay = (patch: Partial<ListDisplay>) =>
    setDisplay((d) => {
      const next = { ...d, ...patch };
      localStorage.setItem(DISPLAY_KEY, JSON.stringify(next));
      return next;
    });
  const changeView = (v: ListView) => {
    setView(v);
    localStorage.setItem(VIEW_KEY, v);
  };

  const rules = flattenFilterRules(query);
  const rows = useMemo(() => applyListView(groups, view, rules, display), [groups, view, rules, display]);
  const sections = useMemo(() => sectionsOf(rows, display), [rows, display]);
  const counts = useMemo(() => viewCounts(groups, display.showArchived), [groups, display.showArchived]);
  const archivedCount = useMemo(() => groups.reduce((n, g) => n + g.units.filter((u) => u.archived_at).length, 0), [groups]);
  const hidden = counts[view] - rows.length;
  const selectedGroup = groups.find((g) => g.id === selected) ?? null;
  const has = (p: ListProp) => display.props.includes(p);
  const clearAll = () => {
    setQuery(createFilterQuery());
    changeView('all');
  };

  const fields: FilterField[] = [
    {
      id: 'stage', label: '狀態', icon: <CircleCheck className="size-3.5" />, type: 'select', operators: SELECT_OPERATORS, defaultOperator: 'is_any_of',
      options: (['property', 'ownership_changed'] as const).map((s) => ({ value: s, label: stageLabel(s), icon: <StageIcon stage={s} className="size-3.5" />, description: `${counts[s]} 個物件` })),
    },
    {
      id: 'source', label: '來源', icon: <FileInput className="size-3.5" />, type: 'select', operators: SELECT_OPERATORS, defaultOperator: 'is_any_of',
      options: SOURCE_KEYS.map((k) => ({ value: k, label: sourceLabel(k), description: `${groups.filter((g) => sourceKey(g) === k).length} 個物件` })),
    },
    {
      id: 'type', label: '型態', icon: <Home className="size-3.5" />, type: 'select', operators: SELECT_OPERATORS, defaultOperator: 'is_any_of',
      options: PROPERTY_TYPES.map((t) => ({ value: t, label: t })),
    },
    { id: 'keyword', label: '名稱、地址、建號、顯示編碼', icon: <Search className="size-3.5" />, type: 'text', defaultOperator: 'contains', operators: TEXT_OPERATORS },
  ];

  const toggleSection = (key: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <ReuiRoot className="flex min-h-[480px] flex-col overflow-hidden rounded-xl border bg-background">
      {/* 頁首：標題與建立動作。標題和選單名稱相同 */}
      <div className="flex h-12 shrink-0 items-center gap-3 border-b px-6">
        <Building2 className="size-4 text-muted-foreground" aria-hidden />
        <h1 className="text-sm font-medium">{NAV_LABEL.properties}</h1>
        <Link href={REGISTRATIONS_TAB_HREF} className="text-sm text-muted-foreground hover:text-foreground">
          登錄申請<span className="ml-1 tabular-nums">{registrationCount}</span>
        </Link>
        <div className="ml-auto flex items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
            <Link href="/properties">回到舊版</Link>
          </Button>
          {canRegister && (
            <Button asChild size="sm">
              <Link href={REGISTER_PROPERTY_HREF}>
                <Plus />
                登錄物件
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* 工具列：左邊快速檢視，右邊篩選與顯示面板 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-6 py-2">
        <ToggleGroup type="single" value={view} onValueChange={(v) => v && changeView(v as ListView)} size="sm" spacing={1} aria-label="快速檢視">
          {LIST_VIEWS.map((v) => (
            <ToggleGroupItem key={v} value={v} className="px-3 data-[state=on]:bg-accent">
              {VIEW_LABEL[v]}
              <span className="text-muted-foreground tabular-nums">{counts[v]}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="ml-auto flex items-center gap-1.5">
          <span role="status" className="mr-1 text-xs text-muted-foreground tabular-nums">
            {rows.length} / {counts.all}
          </span>
          {/* 沒有條件時篩選按鈕在工具列；有條件後改由下方的標籤列承接，避免同一組條件出現兩次 */}
          {rules.length === 0 && (
            <Filters
              fields={fields}
              query={query}
              onQueryChange={(q) => setQuery(q)}
              labels={FILTER_LABELS}
              operatorLabels={OPERATOR_LABELS}
              size="sm"
              trigger={
                <Button variant="ghost" size="icon-sm" aria-label="新增篩選條件">
                  <ListFilter />
                </Button>
              }
            />
          )}
          <DisplayMenu display={display} onChange={patchDisplay} archivedCount={archivedCount} />
        </div>
      </div>

      {/* 篩選標籤列：有條件時才出現，每一條一個標籤 */}
      {rules.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-6 py-2">
          <Filters
            fields={fields}
            query={query}
            onQueryChange={(q) => setQuery(q)}
            labels={FILTER_LABELS}
            operatorLabels={OPERATOR_LABELS}
            size="sm"
            showClear
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label="再加一個篩選條件">
                <Plus />
              </Button>
            }
          />
        </div>
      )}

      <div className="flex-1">
        {groups.length === 0 ? (
          <EmptyList canRegister={canRegister} registrationCount={registrationCount} />
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-20 text-sm">
            <p className="text-muted-foreground">沒有符合條件的物件</p>
            <div className="flex items-center gap-4 rounded-lg border px-4 py-2.5">
              <span>
                <span className="tabular-nums">{hidden}</span> <span className="text-muted-foreground">個物件被篩選隱藏</span>
              </span>
              <Button variant="ghost" size="sm" onClick={clearAll}>
                清除篩選
                <X />
              </Button>
            </div>
          </div>
        ) : (
          sections.map((section) => (
            <Collapsible key={section.key} open={!collapsed.has(section.key)} onOpenChange={() => toggleSection(section.key)}>
              {display.group !== 'none' && (
                <CollapsibleTrigger className="group/g flex min-h-9 w-full items-center gap-2 border-b bg-muted/50 px-6 text-left text-sm hover:bg-muted">
                  <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]/g:rotate-90" aria-hidden />
                  {display.group === 'stage' && <StageIcon stage={section.key as ListedPropertyStage} className="size-3.5" />}
                  <span className="font-medium">{section.label}</span>
                  <span className="text-muted-foreground tabular-nums">{section.rows.length}</span>
                </CollapsibleTrigger>
              )}
              <CollapsibleContent>
                {section.rows.map((group) => (
                  <PropertyRow
                    key={group.id}
                    group={group}
                    has={has}
                    showUnits={display.units}
                    groupBy={display.group}
                    active={selected === group.id}
                    onOpen={() => setSelected(group.id)}
                  />
                ))}
                {section.rows.length === 0 && <p className="border-b px-12 py-3 text-xs text-muted-foreground">沒有物件</p>}
              </CollapsibleContent>
            </Collapsible>
          ))
        )}
      </div>

      <Sheet modal={false} open={!!selectedGroup} onOpenChange={(open) => !open && setSelected(null)}>
        <SheetContent
          side="right"
          showCloseButton={false}
          // 點列表的別一列是換內容，不是關閉。antd 的彈出層（編輯表單、封存確認）掛在 body，點它們也不關閉
          onInteractOutside={(e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest?.('[data-property-row], .ant-modal-root, .ant-popover, .ant-dropdown, .ant-message')) e.preventDefault();
          }}
          className="w-full gap-0 p-0 shadow-2xl data-[side=right]:w-[min(640px,100vw)] data-[side=right]:sm:max-w-[min(640px,100vw)]"
        >
          {selectedGroup && (
            <>
              <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
                <StageIcon stage={selectedGroup.stage as ListedPropertyStage} />
                <SheetTitle className="min-w-0 flex-1 truncate text-sm font-medium">{representativeUnit(selectedGroup).name}</SheetTitle>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/properties/${selectedGroup.id}`}>
                    <Maximize2 />
                    開啟完整頁
                  </Link>
                </Button>
                <SheetClose asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="關閉">
                    <X />
                  </Button>
                </SheetClose>
              </div>
              <SheetDescription className="sr-only">物件的摘要與租賃單位</SheetDescription>
              <div className="min-h-0 flex-1 overflow-y-auto p-6">
                <PropertyPeek group={selectedGroup} showArchived={display.showArchived} onEdit={setEditing} onChanged={refresh} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <PropertyEditorModal editing={editing} vocabulary={vocabulary} onClose={() => setEditing(null)} onSaved={refresh} />
    </ReuiRoot>
  );
}

function PropertyRow({
  group,
  has,
  showUnits,
  groupBy,
  active,
  onOpen,
}: {
  group: PropertyGroup;
  has: (p: ListProp) => boolean;
  showUnits: boolean;
  groupBy: ListGroupBy;
  active: boolean;
  onOpen: () => void;
}) {
  const unit = representativeUnit(group);
  const rent = rentSummary(group);
  const source = sourceTagText(group.source);
  // 物件本身就是一個單位（整戶）時，不再重複列出
  const subUnits = showUnits && !(group.units.length === 1 && group.units[0]!.id === group.id) ? group.units : [];
  return (
    <div>
      <button
        type="button"
        data-property-row
        onClick={onOpen}
        aria-current={active || undefined}
        className={`flex min-h-11 w-full items-center gap-3 border-b px-6 text-left text-sm hover:bg-accent/60 ${active ? 'bg-accent' : ''}`}
      >
        {groupBy !== 'stage' && <StageIcon stage={group.stage as ListedPropertyStage} />}
        <span className="min-w-0 shrink truncate font-medium">{unit.name}</span>
        {has('address') && <span className="hidden min-w-0 flex-1 truncate text-muted-foreground md:inline">{group.address}</span>}
        {!has('address') && <span className="flex-1" />}
        {has('source') && source && groupBy !== 'source' && (
          <span className="hidden lg:inline-flex">
            <Pill>
              <Tag className="size-3" aria-hidden />
              {source}
            </Pill>
          </span>
        )}
        {has('anchor') && <span className="hidden w-44 shrink-0 truncate text-xs text-muted-foreground xl:inline">{anchorSummary(group.anchor)}</span>}
        {has('units') && (
          <span className="inline-flex w-16 shrink-0 items-center justify-end gap-1 text-xs text-muted-foreground tabular-nums">
            <LayoutList className="size-3.5" aria-hidden />
            {group.units.length}
            <span className="sr-only">個租賃單位</span>
          </span>
        )}
        {has('rent') && <span className="hidden w-32 shrink-0 text-right text-xs tabular-nums sm:inline">{rent ?? '—'}</span>}
      </button>
      {subUnits.map((u, i) => (
        <Link
          key={u.id}
          href={`/properties/${u.id}`}
          className="relative flex min-h-9 items-center gap-3 border-b pr-6 pl-14 text-sm text-muted-foreground hover:bg-accent/60"
        >
          <span aria-hidden className={`absolute top-0 left-8 w-px bg-border ${i === subUnits.length - 1 ? 'h-1/2' : 'h-full'}`} />
          <span aria-hidden className="absolute top-1/2 left-8 h-px w-3 bg-border" />
          <span className="w-24 shrink-0 font-mono text-xs">{u.unit?.display_code ?? '—'}</span>
          <span className="min-w-0 flex-1 truncate text-foreground/90">{u.name}</span>
          {u.archived_at && <Pill>已封存</Pill>}
          <span className="hidden w-16 shrink-0 text-xs sm:inline">{u.type}</span>
          <span className="hidden w-16 shrink-0 text-right text-xs tabular-nums sm:inline">{u.size != null ? `${u.size} 坪` : '—'}</span>
          <span className="w-32 shrink-0 text-right text-xs tabular-nums">{u.default_rent != null ? `$${u.default_rent.toLocaleString('en-US')}` : '—'}</span>
        </Link>
      ))}
    </div>
  );
}

function DisplayMenu({ display, onChange, archivedCount }: { display: ListDisplay; onChange: (p: Partial<ListDisplay>) => void; archivedCount: number }) {
  const row = (label: string, control: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {control}
    </div>
  );
  const select = <K extends string>(value: K, options: Record<K, string>, on: (v: K) => void, label: string) => (
    <Select value={value} onValueChange={(v) => on(v as K)}>
      <SelectTrigger size="sm" className="w-32" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(options) as K[]).map((k) => (
          <SelectItem key={k} value={k}>
            {options[k]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <SlidersHorizontal />
          顯示
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <div className="border-b pb-2">
          {row('分組', select<ListGroupBy>(display.group, GROUP_LABEL, (group) => onChange({ group }), '分組'))}
          {row('排序', select<ListOrder>(display.order, ORDER_LABEL, (order) => onChange({ order }), '排序'))}
        </div>
        <div className="border-b py-2">
          {row('列出租賃單位', <Switch size="sm" checked={display.units} onCheckedChange={(units) => onChange({ units })} aria-label="列出租賃單位" />)}
          {row('顯示空的分組', <Switch size="sm" checked={display.showEmptyGroups} onCheckedChange={(showEmptyGroups) => onChange({ showEmptyGroups })} aria-label="顯示空的分組" />)}
          {archivedCount > 0 &&
            row(
              `顯示已封存（${archivedCount}）`,
              <Switch size="sm" checked={display.showArchived} onCheckedChange={(showArchived) => onChange({ showArchived })} aria-label="顯示已封存" />,
            )}
        </div>
        <div className="pt-2">
          <div className="mb-2 text-sm text-muted-foreground">顯示欄位</div>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(PROP_LABEL) as ListProp[]).map((p) => {
              const on = display.props.includes(p);
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange({ props: on ? display.props.filter((x) => x !== p) : [...display.props, p] })}
                  className={`min-h-6 rounded-md border px-2 py-1 text-xs transition-colors ${on ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {PROP_LABEL[p]}
                </button>
              );
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 組織還沒有任何物件：寫原因與去處，動作用 default（backoffice-ui 空狀態規則）。 */
function EmptyList({ canRegister, registrationCount }: { canRegister: boolean; registrationCount: number }) {
  return (
    <div className="flex flex-col items-center gap-4 px-6 py-24 text-center text-sm">
      <Building2 className="size-8 text-muted-foreground" aria-hidden />
      <p className="max-w-md text-muted-foreground">{PROPERTIES_EMPTY_TEXT}</p>
      <div className="flex gap-2">
        {canRegister && (
          <Button asChild variant="outline" size="sm">
            <Link href={REGISTER_PROPERTY_HREF}>
              <Plus />
              登錄物件
            </Link>
          </Button>
        )}
        {registrationCount > 0 && (
          <Button asChild variant="outline" size="sm">
            <Link href={REGISTRATIONS_TAB_HREF}>查看登錄申請（{registrationCount}）</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

