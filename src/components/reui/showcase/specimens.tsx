'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Bold, Building2, CalendarDays, ChevronDown, FileText, Italic, Search, Underline } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/reui/ui/accordion';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/reui/ui/alert-dialog';
import { AspectRatio } from '@/components/reui/ui/aspect-ratio';
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount } from '@/components/reui/ui/avatar';
import { Badge } from '@/components/reui/ui/badge';
import { Breadcrumb, BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/ui/breadcrumb';
import { Button } from '@/components/reui/ui/button';
import { ButtonGroup, ButtonGroupSeparator, ButtonGroupText } from '@/components/reui/ui/button-group';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/reui/ui/card';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/ui/collapsible';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/reui/ui/context-menu';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/reui/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/reui/ui/empty';
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldTitle } from '@/components/reui/ui/field';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/reui/ui/hover-card';
import { IconPlaceholder } from '@/components/reui/ui/icon-placeholder';
import { Input } from '@/components/reui/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/reui/ui/input-group';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/reui/ui/item';
import { Kbd, KbdGroup } from '@/components/reui/ui/kbd';
import { Label } from '@/components/reui/ui/label';
import { Menubar, MenubarContent, MenubarItem, MenubarMenu, MenubarSeparator, MenubarTrigger } from '@/components/reui/ui/menubar';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { NavigationMenu, NavigationMenuContent, NavigationMenuItem, NavigationMenuLink, NavigationMenuList, NavigationMenuTrigger } from '@/components/reui/ui/navigation-menu';
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from '@/components/reui/ui/pagination';
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/reui/ui/popover';
import { Progress } from '@/components/reui/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/reui/ui/radio-group';
import { ScrollArea } from '@/components/reui/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { Separator } from '@/components/reui/ui/separator';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/reui/ui/sheet';
import { Skeleton } from '@/components/reui/ui/skeleton';
import { Slider } from '@/components/reui/ui/slider';
import { Spinner } from '@/components/reui/ui/spinner';
import { Switch } from '@/components/reui/ui/switch';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import { Textarea } from '@/components/reui/ui/textarea';
import { Toggle } from '@/components/reui/ui/toggle';
import { ToggleGroup, ToggleGroupItem } from '@/components/reui/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/reui/ui/tooltip';
import FilterBar from '@/components/reui/patterns/FilterBar';
import ListRow, { StatusBadge, type ListRowData } from '@/components/reui/patterns/ListRow';
import RowGroup from '@/components/reui/patterns/RowGroup';
import type { SpecimenId, SpecimenPart } from './specimen-ids';

// 設計系統展示站的範例（#1132）：每個基礎元件與組合元件的範例、變體、尺寸與狀態，全部是頁面實際在用的同一份元件（ui/、patterns/），不另外手寫。
// 外觀只來自元件本身與主題檔；這裡只排版（間距、寬度），不寫色碼、px 與任意值（G1、G2）。
// 單欄版型的展示變體（SingleTemplate variant="showcase"）用 specimenItems() 讀這裡，一項一列：左邊名稱，右邊真的元件。
// 某一段還沒做時不寫假內容：回傳 undefined，元件頁略過那一段；元件本身沒有這種選項時用 NONE，元件頁寫明沒有。

export interface SpecimenItem {
  label: string;
  /** 一句話講什麼時候用這一種。 */
  note?: string;
  node: ReactNode;
}

/** 元件本身沒有這種選項。 */
export const NONE = 'none' as const;

type Part = readonly SpecimenItem[] | typeof NONE;

export interface Specimen {
  example?: ReactNode;
  variants?: Part;
  sizes?: Part;
  states?: Part;
}

/** 量出元件實際渲染的高度，和範例並排顯示。值是瀏覽器算出來的，不另外抄數字。 */
function Measured({ children, what = 'height' }: { children: ReactNode; what?: 'height' | 'width' }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<number | null>(null);
  useEffect(() => {
    const target = ref.current?.firstElementChild;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    setSize(Math.round(what === 'height' ? rect.height : rect.width));
  }, [what]);
  return (
    <span className="flex items-center gap-3">
      <span ref={ref} className="contents">
        {children}
      </span>
      <span data-slot="measured" className="text-xs font-medium whitespace-nowrap text-muted-foreground tabular-nums">
        {size === null ? '' : `${what === 'height' ? '高' : '寬'} ${size}px`}
      </span>
    </span>
  );
}

const item = (label: string, node: ReactNode, note?: string): SpecimenItem => ({ label, node, note });

const ROWS: readonly ListRowData[] = [
  { id: 'c1', href: '#c1', title: '信義路三段 120 號 5 樓', details: ['租賃合約', '屋主 王小明'], status: { label: '簽署中', tone: 'progress' }, trailing: { text: '2 天' } },
  { id: 'c2', href: '#c2', title: '民生東路二段 88 號 3 樓之 2', details: ['包租合約'], status: { label: '待審核', tone: 'warning' }, trailing: { text: '6 天', warn: true } },
  { id: 'c3', href: '#c3', title: '中山北路一段 33 號', details: ['委託管理合約', '屋主 陳美玲'], status: { label: '已完成', tone: 'success' } },
];

export const SPECIMENS: Record<SpecimenId, Specimen> = {
  button: {
    example: (
      <span className="flex items-center gap-2">
        <Button>送出審核</Button>
        <Button variant="outline">儲存草稿</Button>
      </span>
    ),
    variants: [
      item('主要', <Button>送出審核</Button>, '每個畫面至多一個，放在頁首右端'),
      item('外框', <Button variant="outline">儲存草稿</Button>, '一般的次要動作'),
      item('淡色', <Button variant="secondary">加入備註</Button>),
      item('無框', <Button variant="ghost">取消</Button>, '工具列與不搶眼的動作'),
      item('危險', <Button variant="destructive">退回</Button>, '會讓東西失效的動作，送出前確認'),
      item('連結樣式', <Button variant="link">查看合約</Button>),
    ],
    sizes: [
      item('小', <Measured><Button size="sm">儲存</Button></Measured>),
      item('預設', <Measured><Button>儲存</Button></Measured>, '所有頁面的按鈕都用這一種'),
      item('大', <Measured><Button size="lg">儲存</Button></Measured>),
      item('只有圖示', <Measured><Button size="icon" variant="outline" aria-label="搜尋"><Search aria-hidden /></Button></Measured>),
    ],
    states: [
      item('停用', <Button disabled>送出審核</Button>, '原因寫在旁邊或表單的錯誤裡'),
      item('處理中', <Button disabled><Spinner aria-label="處理中" />送出中</Button>),
      item('帶圖示', <Button variant="outline"><FileText aria-hidden />下載合約</Button>),
    ],
  },
  'button-group': {
    example: (
      <ButtonGroup aria-label="合約的動作">
        <Button variant="outline">預覽</Button>
        <Button variant="outline">下載</Button>
        <Button variant="outline">複製為新草稿</Button>
      </ButtonGroup>
    ),
    variants: [
      item('有分隔線', <ButtonGroup aria-label="版本"><Button variant="secondary">上一版</Button><ButtonGroupSeparator /><Button variant="secondary">下一版</Button></ButtonGroup>),
      item('帶文字', <ButtonGroup aria-label="頁數"><ButtonGroupText>第 2 頁</ButtonGroupText><Button variant="outline">下一頁</Button></ButtonGroup>),
      item('直向', <ButtonGroup orientation="vertical" aria-label="排序"><Button variant="outline">往上</Button><Button variant="outline">往下</Button></ButtonGroup>),
    ],
    sizes: NONE,
    states: [item('其中一顆停用', <ButtonGroup aria-label="版本"><Button variant="outline" disabled>上一版</Button><Button variant="outline">下一版</Button></ButtonGroup>)],
  },
  input: {
    example: <Input aria-label="物件名稱" placeholder="例如：信義路三段 120 號 5 樓" className="w-72" />,
    variants: [
      item('文字', <Input aria-label="屋主姓名" defaultValue="王小明" className="w-72" />),
      item('數字', <Input aria-label="月租金" type="number" defaultValue={25000} className="w-40" />),
      item('日期', <Input aria-label="起租日" type="date" defaultValue="2027-01-01" className="w-48" />),
    ],
    sizes: [item('預設', <Measured><Input aria-label="押金" defaultValue="50000" className="w-40" /></Measured>)],
    states: [
      item('空值', <Input aria-label="備註" placeholder="沒有填寫" className="w-72" />),
      item('停用', <Input aria-label="合約編號" defaultValue="C-2026-0012" disabled className="w-72" />),
      item('錯誤', <Input aria-label="統一編號" defaultValue="1234" aria-invalid className="w-72" />, '同時要寫出錯誤原因'),
      item('唯讀', <Input aria-label="建號" defaultValue="01234-000" readOnly className="w-72" />),
    ],
  },
  'input-group': {
    example: (
      <InputGroup className="w-64">
        <InputGroupInput aria-label="月租金" defaultValue="25000" />
        <InputGroupAddon align="inline-end">
          <InputGroupText>元</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    ),
    variants: [
      item('前面加圖示', <InputGroup className="w-64"><InputGroupInput aria-label="搜尋物件" placeholder="搜尋物件" /><InputGroupAddon><Search aria-hidden /></InputGroupAddon></InputGroup>),
      item('後面加單位', <InputGroup className="w-64"><InputGroupInput aria-label="坪數" defaultValue="32.5" /><InputGroupAddon align="inline-end"><InputGroupText>坪</InputGroupText></InputGroupAddon></InputGroup>),
    ],
    sizes: NONE,
    states: [item('停用', <InputGroup className="w-64" data-disabled><InputGroupInput aria-label="押金" defaultValue="50000" disabled /><InputGroupAddon align="inline-end"><InputGroupText>元</InputGroupText></InputGroupAddon></InputGroup>)],
  },
  textarea: {
    example: <Textarea aria-label="退回原因" placeholder="寫出要補的資料" className="w-96" />,
    variants: NONE,
    sizes: NONE,
    states: [
      item('有內容', <Textarea aria-label="備註" defaultValue="屋主要求簽約前再看一次設備清單。" className="w-96" />),
      item('停用', <Textarea aria-label="審核意見" defaultValue="已通過" disabled className="w-96" />),
      item('錯誤', <Textarea aria-label="退回原因" aria-invalid className="w-96" />),
    ],
  },
  label: {
    example: (
      <span className="flex flex-col gap-2">
        <Label htmlFor="specimen-label">承租人姓名</Label>
        <Input id="specimen-label" defaultValue="林志豪" className="w-64" />
      </span>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  field: {
    example: (
      <Field className="w-80">
        <FieldLabel htmlFor="specimen-field">月租金</FieldLabel>
        <Input id="specimen-field" defaultValue="25000" />
        <FieldDescription>寫在合約第三條，送簽後不能改。</FieldDescription>
      </Field>
    ),
    variants: [
      item('上下排', <Field className="w-80"><FieldLabel htmlFor="specimen-field-v">押金</FieldLabel><Input id="specimen-field-v" defaultValue="50000" /></Field>, '表單一律上下排'),
      item('左右排', <Field orientation="horizontal" className="w-80"><Checkbox id="specimen-field-h" defaultChecked /><FieldLabel htmlFor="specimen-field-h">可以養寵物</FieldLabel></Field>, '核取方塊與開關'),
    ],
    sizes: NONE,
    states: [
      item('錯誤', <Field data-invalid className="w-80"><FieldLabel htmlFor="specimen-field-e">統一編號</FieldLabel><Input id="specimen-field-e" defaultValue="1234" aria-invalid aria-describedby="specimen-field-e-error" /><FieldError id="specimen-field-e-error">統一編號是 8 碼數字</FieldError></Field>),
    ],
  },
  checkbox: {
    example: (
      <Field orientation="horizontal">
        <Checkbox id="specimen-checkbox" />
        <FieldLabel htmlFor="specimen-checkbox">已核對謄本</FieldLabel>
      </Field>
    ),
    variants: NONE,
    sizes: NONE,
    states: [
      item('沒勾', <Checkbox aria-label="沒勾" />),
      item('勾選', <Checkbox aria-label="勾選" defaultChecked />),
      item('部分勾選', <Checkbox aria-label="部分勾選" checked="indeterminate" />),
      item('停用', <Checkbox aria-label="停用" disabled />),
      item('錯誤', <Checkbox aria-label="錯誤" aria-invalid />),
    ],
  },
  'radio-group': {
    example: (
      <RadioGroup defaultValue="lease" aria-label="合約類型">
        {[
          ['lease', '租賃合約'],
          ['management', '委託管理合約'],
          ['master', '包租合約'],
        ].map(([value, label]) => (
          <Field key={value} orientation="horizontal">
            <RadioGroupItem id={`specimen-radio-${value}`} value={value} />
            <FieldLabel htmlFor={`specimen-radio-${value}`} className="font-normal">
              {label}
            </FieldLabel>
          </Field>
        ))}
      </RadioGroup>
    ),
    variants: NONE,
    sizes: NONE,
    states: [
      item('選中', <RadioGroup defaultValue="a" aria-label="選中"><RadioGroupItem value="a" aria-label="選中的選項" /></RadioGroup>),
      item('停用', <RadioGroup aria-label="停用"><RadioGroupItem value="a" aria-label="停用的選項" disabled /></RadioGroup>),
    ],
  },
  switch: {
    example: (
      <Field orientation="horizontal">
        <Switch id="specimen-switch" defaultChecked />
        <FieldLabel htmlFor="specimen-switch">到期前 30 天通知屋主</FieldLabel>
      </Field>
    ),
    variants: NONE,
    sizes: [
      item('小', <Measured><Switch size="sm" aria-label="小的開關" /></Measured>),
      item('預設', <Measured><Switch aria-label="預設的開關" /></Measured>),
    ],
    states: [
      item('開', <Switch aria-label="開" defaultChecked />),
      item('關', <Switch aria-label="關" />),
      item('停用', <Switch aria-label="停用" disabled />),
    ],
  },
  'native-select': {
    example: (
      <NativeSelect aria-label="縣市" defaultValue="taipei" className="w-48">
        <NativeSelectOption value="taipei">臺北市</NativeSelectOption>
        <NativeSelectOption value="new-taipei">新北市</NativeSelectOption>
        <NativeSelectOption value="taoyuan">桃園市</NativeSelectOption>
      </NativeSelect>
    ),
    variants: NONE,
    sizes: [
      item('小', <Measured><NativeSelect size="sm" aria-label="小的選單"><NativeSelectOption value="a">臺北市</NativeSelectOption></NativeSelect></Measured>),
      item('預設', <Measured><NativeSelect aria-label="預設的選單"><NativeSelectOption value="a">臺北市</NativeSelectOption></NativeSelect></Measured>),
    ],
    states: [
      item('還沒選', <NativeSelect aria-label="還沒選" defaultValue=""><NativeSelectOption value="" disabled>請選擇縣市</NativeSelectOption><NativeSelectOption value="a">臺北市</NativeSelectOption></NativeSelect>),
      item('停用', <NativeSelect aria-label="停用" disabled><NativeSelectOption value="a">臺北市</NativeSelectOption></NativeSelect>),
      item('錯誤', <NativeSelect aria-label="錯誤" aria-invalid defaultValue=""><NativeSelectOption value="" disabled>請選擇縣市</NativeSelectOption></NativeSelect>),
    ],
  },
  select: {
    example: (
      <Select defaultValue="lease">
        <SelectTrigger aria-label="合約類型" className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="lease">租賃合約</SelectItem>
          <SelectItem value="management">委託管理合約</SelectItem>
          <SelectItem value="master">包租合約</SelectItem>
          <SelectItem value="sublease">轉租合約</SelectItem>
        </SelectContent>
      </Select>
    ),
    variants: NONE,
    sizes: [
      item('小', <Measured><Select defaultValue="a"><SelectTrigger size="sm" aria-label="小的選單"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="a">租賃合約</SelectItem></SelectContent></Select></Measured>),
      item('預設', <Measured><Select defaultValue="a"><SelectTrigger aria-label="預設的選單"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="a">租賃合約</SelectItem></SelectContent></Select></Measured>),
    ],
    states: [
      item('還沒選', <Select><SelectTrigger aria-label="還沒選" className="w-48"><SelectValue placeholder="請選擇合約類型" /></SelectTrigger><SelectContent><SelectItem value="a">租賃合約</SelectItem></SelectContent></Select>),
      item('停用', <Select disabled defaultValue="a"><SelectTrigger aria-label="停用" className="w-48"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="a">租賃合約</SelectItem></SelectContent></Select>),
    ],
  },
  slider: {
    example: <Slider aria-label="租期（月）" defaultValue={[12]} min={1} max={36} className="w-64 py-2" />,
    variants: [item('範圍', <Slider aria-label="租金範圍" defaultValue={[15000, 30000]} min={5000} max={60000} step={1000} className="w-64 py-2" />)],
    sizes: NONE,
    states: [item('停用', <Slider aria-label="停用" defaultValue={[12]} max={36} disabled className="w-64 py-2" />)],
  },
  toggle: {
    example: (
      <Toggle aria-label="粗體">
        <Bold aria-hidden />
      </Toggle>
    ),
    variants: [
      item('預設', <Toggle aria-label="斜體"><Italic aria-hidden /></Toggle>),
      item('外框', <Toggle variant="outline" aria-label="底線"><Underline aria-hidden /></Toggle>),
    ],
    sizes: [
      item('小', <Measured><Toggle size="sm" aria-label="小的切換鈕"><Bold aria-hidden /></Toggle></Measured>),
      item('預設', <Measured><Toggle aria-label="預設的切換鈕"><Bold aria-hidden /></Toggle></Measured>),
      item('大', <Measured><Toggle size="lg" aria-label="大的切換鈕"><Bold aria-hidden /></Toggle></Measured>),
    ],
    states: [
      item('按下', <Toggle aria-label="按下" defaultPressed><Bold aria-hidden /></Toggle>),
      item('停用', <Toggle aria-label="停用" disabled><Bold aria-hidden /></Toggle>),
    ],
  },
  'toggle-group': {
    example: (
      <ToggleGroup type="single" defaultValue="month" aria-label="期間">
        <ToggleGroupItem value="week">週</ToggleGroupItem>
        <ToggleGroupItem value="month">月</ToggleGroupItem>
        <ToggleGroupItem value="year">年</ToggleGroupItem>
      </ToggleGroup>
    ),
    variants: [
      item('單選', <ToggleGroup type="single" defaultValue="a" aria-label="單選"><ToggleGroupItem value="a">全部</ToggleGroupItem><ToggleGroupItem value="b">我的</ToggleGroupItem></ToggleGroup>),
      item('複選', <ToggleGroup type="multiple" defaultValue={['b']} aria-label="文字樣式"><ToggleGroupItem value="a" aria-label="粗體"><Bold aria-hidden /></ToggleGroupItem><ToggleGroupItem value="b" aria-label="斜體"><Italic aria-hidden /></ToggleGroupItem></ToggleGroup>),
      item('外框', <ToggleGroup type="single" variant="outline" defaultValue="a" aria-label="外框"><ToggleGroupItem value="a">清單</ToggleGroupItem><ToggleGroupItem value="b">卡片</ToggleGroupItem></ToggleGroup>),
    ],
    sizes: [
      item('小', <Measured><ToggleGroup type="single" size="sm" aria-label="小"><ToggleGroupItem value="a">週</ToggleGroupItem><ToggleGroupItem value="b">月</ToggleGroupItem></ToggleGroup></Measured>),
      item('預設', <Measured><ToggleGroup type="single" aria-label="預設"><ToggleGroupItem value="a">週</ToggleGroupItem><ToggleGroupItem value="b">月</ToggleGroupItem></ToggleGroup></Measured>),
      item('大', <Measured><ToggleGroup type="single" size="lg" aria-label="大"><ToggleGroupItem value="a">週</ToggleGroupItem><ToggleGroupItem value="b">月</ToggleGroupItem></ToggleGroup></Measured>),
    ],
    states: [item('其中一項停用', <ToggleGroup type="single" aria-label="停用"><ToggleGroupItem value="a">週</ToggleGroupItem><ToggleGroupItem value="b" disabled>年</ToggleGroupItem></ToggleGroup>)],
  },
  card: {
    example: (
      <Card className="w-96">
        <CardHeader>
          <CardTitle>租金與押金</CardTitle>
          <CardDescription>寫在合約第三條</CardDescription>
          <CardAction>
            <Button variant="outline" size="sm">修改</Button>
          </CardAction>
        </CardHeader>
        <CardContent>月租金 25,000 元，押金兩個月 50,000 元。</CardContent>
        <CardFooter>
          <Button variant="ghost" size="sm">查看歷史紀錄</Button>
        </CardFooter>
      </Card>
    ),
    variants: NONE,
    sizes: [
      item('預設', <Card className="w-80"><CardHeader><CardTitle>物件</CardTitle></CardHeader><CardContent>信義路三段 120 號 5 樓</CardContent></Card>),
      item('精簡', <Card size="sm" className="w-80"><CardHeader><CardTitle>物件</CardTitle></CardHeader><CardContent>信義路三段 120 號 5 樓</CardContent></Card>),
    ],
    states: NONE,
  },
  separator: {
    example: (
      <span className="flex w-80 flex-col gap-3">
        <span>屋主：王小明</span>
        <Separator />
        <span>承租人：林志豪</span>
      </span>
    ),
    variants: [
      item('橫向', <Separator className="w-64" />),
      item('直向', <span className="flex h-5 items-center gap-3"><span>租賃合約</span><Separator orientation="vertical" /><span>包租合約</span></span>),
    ],
    sizes: NONE,
    states: NONE,
  },
  'scroll-area': {
    example: (
      <ScrollArea className="h-32 w-72 rounded-(--radius-control) border">
        <ul className="flex flex-col gap-2 p-3">
          {Array.from({ length: 12 }, (_, i) => (
            <li key={i}>第 {i + 1} 期租金</li>
          ))}
        </ul>
      </ScrollArea>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'aspect-ratio': {
    example: (
      <span className="block w-64">
        <AspectRatio ratio={4 / 3} className="flex items-center justify-center rounded-(--radius-control) border bg-muted text-muted-foreground">
          <Building2 aria-hidden />
        </AspectRatio>
      </span>
    ),
    variants: [
      item('4:3', <span className="block w-40"><AspectRatio ratio={4 / 3} className="rounded-(--radius-control) border bg-muted" /></span>, '刊登照片'),
      item('16:9', <span className="block w-40"><AspectRatio ratio={16 / 9} className="rounded-(--radius-control) border bg-muted" /></span>),
    ],
    sizes: NONE,
    states: NONE,
  },
  table: {
    example: (
      <Table className="w-full">
        <TableCaption className="mt-0 mb-2 caption-top text-left">租金收取紀錄</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">期別</TableHead>
            <TableHead scope="col">應收日</TableHead>
            <TableHead scope="col">金額</TableHead>
            <TableHead scope="col">狀態</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {[
            ['第 1 期', '2027-01-05', '25,000 元', '已收'],
            ['第 2 期', '2027-02-05', '25,000 元', '已收'],
            ['第 3 期', '2027-03-05', '25,000 元', '逾期 3 天'],
          ].map((row) => (
            <TableRow key={row[0]}>
              <TableHead scope="row" className="font-normal">{row[0]}</TableHead>
              <TableCell>{row[1]}</TableCell>
              <TableCell className="tabular-nums">{row[2]}</TableCell>
              <TableCell>{row[3]}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    ),
    variants: NONE,
    sizes: NONE,
    states: [
      item('沒有資料', <Table><TableCaption className="mt-0 mb-2 caption-top text-left">還沒有收款紀錄</TableCaption><TableHeader><TableRow><TableHead scope="col">期別</TableHead><TableHead scope="col">金額</TableHead></TableRow></TableHeader><TableBody /></Table>),
    ],
  },
  item: {
    example: (
      <Item variant="outline" className="w-96">
        <ItemContent>
          <ItemTitle>信義路三段 120 號 5 樓</ItemTitle>
          <ItemDescription>租賃合約 · 屋主 王小明</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button variant="outline" size="sm">開啟</Button>
        </ItemActions>
      </Item>
    ),
    variants: [
      item('預設', <Item className="w-96"><ItemContent><ItemTitle>民生東路二段 88 號</ItemTitle></ItemContent></Item>),
      item('外框', <Item variant="outline" className="w-96"><ItemContent><ItemTitle>民生東路二段 88 號</ItemTitle></ItemContent></Item>),
      item('淡底', <Item variant="muted" className="w-96"><ItemContent><ItemTitle>民生東路二段 88 號</ItemTitle></ItemContent></Item>),
    ],
    sizes: [
      item('預設', <Measured><Item variant="outline" className="w-96"><ItemContent><ItemTitle>列表的一列</ItemTitle></ItemContent></Item></Measured>, '列表版型的列高'),
      item('小', <Measured><Item variant="outline" size="sm" className="w-96"><ItemContent><ItemTitle>小的列</ItemTitle></ItemContent></Item></Measured>),
    ],
    states: NONE,
  },
  sidebar: {},
  breadcrumb: {
    example: (
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="#">合約</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>信義路三段 120 號 5 樓</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    ),
    variants: [
      item('有省略', <Breadcrumb><BreadcrumbList><BreadcrumbItem><BreadcrumbLink href="#">物件</BreadcrumbLink></BreadcrumbItem><BreadcrumbSeparator /><BreadcrumbItem><BreadcrumbEllipsis /></BreadcrumbItem><BreadcrumbSeparator /><BreadcrumbItem><BreadcrumbPage>設備清單</BreadcrumbPage></BreadcrumbItem></BreadcrumbList></Breadcrumb>),
    ],
    sizes: NONE,
    states: NONE,
  },
  tabs: {
    example: (
      <Tabs defaultValue="all" className="w-96">
        <TabsList aria-label="檢視">
          <TabsTrigger value="all">全部</TabsTrigger>
          <TabsTrigger value="signing">簽署中</TabsTrigger>
          <TabsTrigger value="done">已完成</TabsTrigger>
        </TabsList>
        <TabsContent value="all">12 份合約</TabsContent>
        <TabsContent value="signing">3 份合約在等簽署</TabsContent>
        <TabsContent value="done">9 份合約已完成</TabsContent>
      </Tabs>
    ),
    variants: [
      item('預設', <Tabs defaultValue="a"><TabsList aria-label="預設"><TabsTrigger value="a">基本資料</TabsTrigger><TabsTrigger value="b">設備</TabsTrigger></TabsList></Tabs>),
      item('底線', <Tabs defaultValue="a"><TabsList variant="line" aria-label="底線"><TabsTrigger value="a">基本資料</TabsTrigger><TabsTrigger value="b">設備</TabsTrigger></TabsList></Tabs>),
    ],
    sizes: NONE,
    states: [item('其中一頁停用', <Tabs defaultValue="a"><TabsList aria-label="停用"><TabsTrigger value="a">基本資料</TabsTrigger><TabsTrigger value="b" disabled>簽署進度</TabsTrigger></TabsList></Tabs>)],
  },
  pagination: {
    example: (
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious href="#" text="上一頁" aria-label="上一頁" />
          </PaginationItem>
          <PaginationItem>
            <PaginationLink href="#">1</PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationLink href="#" isActive>
              2
            </PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationEllipsis />
          </PaginationItem>
          <PaginationItem>
            <PaginationNext href="#" text="下一頁" aria-label="下一頁" />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'navigation-menu': {
    example: (
      <NavigationMenu aria-label="導覽選單">
        <NavigationMenuList>
          <NavigationMenuItem>
            <NavigationMenuTrigger>資產</NavigationMenuTrigger>
            <NavigationMenuContent>
              <ul className="flex w-48 flex-col gap-1 p-1">
                <li>
                  <NavigationMenuLink href="#">物件</NavigationMenuLink>
                </li>
                <li>
                  <NavigationMenuLink href="#">動產</NavigationMenuLink>
                </li>
              </ul>
            </NavigationMenuContent>
          </NavigationMenuItem>
          <NavigationMenuItem>
            <NavigationMenuLink href="#">合約</NavigationMenuLink>
          </NavigationMenuItem>
        </NavigationMenuList>
      </NavigationMenu>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  menubar: {
    example: (
      <Menubar className="w-fit">
        <MenubarMenu>
          <MenubarTrigger>合約</MenubarTrigger>
          <MenubarContent>
            <MenubarItem>預覽</MenubarItem>
            <MenubarItem>下載</MenubarItem>
            <MenubarSeparator />
            <MenubarItem>複製為新草稿</MenubarItem>
          </MenubarContent>
        </MenubarMenu>
        <MenubarMenu>
          <MenubarTrigger>簽署</MenubarTrigger>
          <MenubarContent>
            <MenubarItem>查看簽署進度</MenubarItem>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'dropdown-menu': {
    example: (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            更多動作
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>合約</DropdownMenuLabel>
          <DropdownMenuItem>下載</DropdownMenuItem>
          <DropdownMenuItem>複製為新草稿</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive">撤回</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'context-menu': {
    example: (
      <ContextMenu>
        <ContextMenuTrigger className="flex h-24 w-72 items-center justify-center rounded-(--radius-control) border border-dashed text-muted-foreground">在這裡按右鍵</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>開啟</ContextMenuItem>
          <ContextMenuItem>複製連結</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive">刪除草稿</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  dialog: {
    example: (
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="outline">加入共同承租人</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>加入共同承租人</DialogTitle>
            <DialogDescription>共同承租人會一起收到簽約信。</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="specimen-dialog-name">姓名</FieldLabel>
            <Input id="specimen-dialog-name" />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">取消</Button>
            </DialogClose>
            <Button>加入</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'alert-dialog': {
    example: (
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive">退回</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>退回這份登錄申請？</AlertDialogTitle>
            <AlertDialogDescription>退回後屋主要重新上傳謄本，這個動作不能復原。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive">退回</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  sheet: {
    example: (
      <Sheet>
        <SheetTrigger asChild>
          <Button variant="outline">查看屬性</Button>
        </SheetTrigger>
        <SheetContent side="right">
          <SheetHeader>
            <SheetTitle>屬性</SheetTitle>
            <SheetDescription>信義路三段 120 號 5 樓</SheetDescription>
          </SheetHeader>
        </SheetContent>
      </Sheet>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  popover: {
    example: (
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline">
            <CalendarDays aria-hidden />
            租期
          </Button>
        </PopoverTrigger>
        <PopoverContent>
          <PopoverHeader>
            <PopoverTitle>租期</PopoverTitle>
            <PopoverDescription>2027-01-01 到 2027-12-31，共 12 個月。</PopoverDescription>
          </PopoverHeader>
        </PopoverContent>
      </Popover>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  tooltip: {
    example: (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="icon" aria-label="下載合約">
              <FileText aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>下載合約</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'hover-card': {
    example: (
      <HoverCard>
        <HoverCardTrigger asChild>
          <Button variant="link">王小明</Button>
        </HoverCardTrigger>
        <HoverCardContent>
          <span className="flex flex-col gap-1">
            <span className="font-medium">王小明</span>
            <span className="text-muted-foreground">屋主，持有 3 間物件</span>
          </span>
        </HoverCardContent>
      </HoverCard>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  alert: {
    example: (
      <Alert className="w-96">
        <AlertTitle>這份合約還不能送簽</AlertTitle>
        <AlertDescription>物件的謄本還在審核，通過後才能送簽。</AlertDescription>
      </Alert>
    ),
    variants: [
      item('一般', <Alert className="w-96"><AlertTitle>送簽前請再核對租金</AlertTitle></Alert>),
      item('錯誤', <Alert variant="destructive" className="w-96"><AlertTitle>存不了</AlertTitle><AlertDescription>統一編號是 8 碼數字。</AlertDescription></Alert>),
    ],
    sizes: NONE,
    states: NONE,
  },
  progress: {
    example: <Progress value={60} aria-label="簽署進度" className="w-64" />,
    variants: NONE,
    sizes: NONE,
    states: [
      item('還沒開始', <Progress value={0} aria-label="還沒開始" className="w-64" />),
      item('一半', <Progress value={50} aria-label="一半" className="w-64" />),
      item('完成', <Progress value={100} aria-label="完成" className="w-64" />),
    ],
  },
  skeleton: {
    example: (
      <span className="flex w-80 flex-col gap-2">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-4 w-64" />
        <Skeleton className="h-4 w-40" />
      </span>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  spinner: {
    example: (
      <span className="flex items-center gap-2 text-muted-foreground">
        <Spinner aria-label="處理中" />
        正在產生合約
      </span>
    ),
    variants: NONE,
    sizes: [item('預設', <Measured><Spinner aria-label="處理中" /></Measured>)],
    states: NONE,
  },
  empty: {
    example: (
      <Empty className="w-96 border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileText aria-hidden />
          </EmptyMedia>
          <EmptyTitle>還沒有合約</EmptyTitle>
          <EmptyDescription>物件通過審核後，就能建立第一份合約。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline">前往物件</Button>
        </EmptyContent>
      </Empty>
    ),
    variants: [
      item('只有原因', <Empty className="w-96"><EmptyHeader><EmptyDescription>只有平台營運者身分能開啟審核台。</EmptyDescription></EmptyHeader></Empty>, '沒有權限時不放動作'),
    ],
    sizes: NONE,
    states: NONE,
  },
  badge: {
    example: <StatusBadge status={{ label: '簽署中', tone: 'progress' }} />,
    variants: [
      item('預設', <Badge>新</Badge>),
      item('淡色', <Badge variant="secondary">草稿</Badge>),
      item('外框', <Badge variant="outline">簽署中</Badge>),
      item('危險', <Badge variant="destructive">已退回</Badge>),
      item('無框', <Badge variant="ghost">已封存</Badge>),
    ],
    sizes: NONE,
    states: NONE,
  },
  avatar: {
    example: (
      <Avatar>
        <AvatarFallback>王</AvatarFallback>
      </Avatar>
    ),
    variants: [
      item('一組', <AvatarGroup><Avatar><AvatarFallback>王</AvatarFallback></Avatar><Avatar><AvatarFallback>林</AvatarFallback></Avatar><AvatarGroupCount>+3</AvatarGroupCount></AvatarGroup>, '共有人或案件成員'),
    ],
    sizes: [
      item('小', <Measured><Avatar size="sm"><AvatarFallback>王</AvatarFallback></Avatar></Measured>),
      item('預設', <Measured><Avatar><AvatarFallback>王</AvatarFallback></Avatar></Measured>),
      item('大', <Measured><Avatar size="lg"><AvatarFallback>王</AvatarFallback></Avatar></Measured>),
    ],
    states: NONE,
  },
  accordion: {
    example: (
      <Accordion type="single" collapsible className="w-96">
        <AccordionItem value="deposit">
          <AccordionTrigger>押金怎麼退還？</AccordionTrigger>
          <AccordionContent>租期屆滿、點交完成後 14 天內退還。</AccordionContent>
        </AccordionItem>
        <AccordionItem value="repair">
          <AccordionTrigger>修繕由誰負責？</AccordionTrigger>
          <AccordionContent>依合約第八條，設備自然損耗由出租人負責。</AccordionContent>
        </AccordionItem>
      </Accordion>
    ),
    variants: NONE,
    sizes: NONE,
    states: [
      item('展開', <Accordion type="single" defaultValue="a" collapsible className="w-96"><AccordionItem value="a"><AccordionTrigger>押金怎麼退還？</AccordionTrigger><AccordionContent>點交完成後 14 天內退還。</AccordionContent></AccordionItem></Accordion>),
      item('停用', <Accordion type="single" collapsible className="w-96"><AccordionItem value="a" disabled><AccordionTrigger>簽署進度</AccordionTrigger><AccordionContent>無</AccordionContent></AccordionItem></Accordion>),
    ],
  },
  collapsible: {
    example: (
      <Collapsible className="flex w-80 flex-col gap-2">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="self-start">
            查看設備清單
            <ChevronDown aria-hidden />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>冷氣 2 台、洗衣機 1 台、冰箱 1 台</CollapsibleContent>
      </Collapsible>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  kbd: {
    example: (
      <KbdGroup>
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
      </KbdGroup>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'icon-placeholder': {
    example: (
      <span className="flex items-center gap-3">
        <IconPlaceholder lucide="PlusIcon" aria-hidden />
        <IconPlaceholder lucide="CopyIcon" aria-hidden />
        <IconPlaceholder lucide="ListFilterIcon" aria-hidden />
      </span>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'filter-bar': {
    example: (
      <span className="block w-full rounded-(--radius-control) border [&>[data-slot=filter-bar]]:border-b-0">
        <FilterBar label="檢視">
          <Tabs defaultValue="all">
            <TabsList aria-label="檢視">
              <TabsTrigger value="all">全部</TabsTrigger>
              <TabsTrigger value="mine">我的</TabsTrigger>
            </TabsList>
          </Tabs>
        </FilterBar>
      </span>
    ),
    variants: NONE,
    sizes: NONE,
    states: NONE,
  },
  'row-group': {
    example: (
      <span className="block w-full rounded-(--radius-control) border">
        <RowGroup label="合約">
          {ROWS.slice(0, 2).map((row) => (
            <ListRow key={row.id} row={row} />
          ))}
        </RowGroup>
      </span>
    ),
    variants: NONE,
    sizes: NONE,
    states: [
      item('載入中', <span className="block w-full rounded-(--radius-control) border"><RowGroup label="載入中"><ListRow row={ROWS[0]} loading /><ListRow row={ROWS[1]} loading /></RowGroup></span>),
      item('沒有資料', <Empty className="w-96 border"><EmptyHeader><EmptyDescription>沒有等待簽署的合約。</EmptyDescription></EmptyHeader></Empty>, '沒有列時列表版型不放清單，改用空狀態寫原因'),
    ],
  },
  'list-row': {
    example: (
      <span className="block w-full rounded-(--radius-control) border">
        <RowGroup label="合約">
          <ListRow row={ROWS[0]} />
        </RowGroup>
      </span>
    ),
    variants: [
      item('進行中', <StatusBadge status={{ label: '簽署中', tone: 'progress' }} />),
      item('一般', <StatusBadge status={{ label: '草稿', tone: 'neutral' }} />),
      item('完成', <StatusBadge status={{ label: '已完成', tone: 'success' }} />),
      item('要注意', <StatusBadge status={{ label: '待審核', tone: 'warning' }} />),
      item('錯誤', <StatusBadge status={{ label: '已退回', tone: 'error' }} />),
    ],
    sizes: [item('列高', <Measured><span className="block w-full"><RowGroup label="列高"><ListRow row={ROWS[2]} /></RowGroup></span></Measured>)],
    states: [
      item('長文字', <span className="block w-96 rounded-(--radius-control) border"><RowGroup label="長文字"><ListRow row={{ id: 'long', href: '#long', title: '新北市板橋區文化路一段 188 巷 25 弄 7 號 12 樓之 3', details: ['租賃合約', '屋主 歐陽志明', '承租人 司馬美華'], status: { label: '簽署中', tone: 'progress' } }} /></RowGroup></span>),
      item('缺項', <span className="block w-96 rounded-(--radius-control) border"><RowGroup label="缺項"><ListRow row={{ id: 'bare', title: '中山北路一段 33 號' }} /></RowGroup></span>, '沒有次要文字、狀態與網址'),
      item('超過時限', <span className="block w-96 rounded-(--radius-control) border"><RowGroup label="超過時限"><ListRow row={ROWS[1]} /></RowGroup></span>, '最右邊的天數用警示色'),
      item('載入中', <span className="block w-96 rounded-(--radius-control) border"><RowGroup label="載入中"><ListRow row={ROWS[0]} loading /></RowGroup></span>),
    ],
  },
};

export type SpecimenRows = { kind: 'items'; items: readonly SpecimenItem[] } | { kind: 'none' } | { kind: 'later' };

/** 一段範例的內容。example 是單一項。 */
export function specimenItems(id: string, part: SpecimenPart): SpecimenRows {
  const specimen = (SPECIMENS as Record<string, Specimen | undefined>)[id];
  if (!specimen) return { kind: 'later' };
  if (part === 'example') return specimen.example === undefined ? { kind: 'later' } : { kind: 'items', items: [{ label: '', node: specimen.example }] };
  const value = specimen[part];
  if (value === undefined) return { kind: 'later' };
  if (value === NONE) return { kind: 'none' };
  return { kind: 'items', items: value };
}

/** 元件本身沒有這種選項時的說明。 */
export const SPECIMEN_TEXT = { none: '這個元件沒有這種選項' } as const;

/** 元件的一段範例：一項一段，名稱與一句說明在上（「範例」段的單一項不寫名稱，段標題已是「範例」），真的元件在下（data-slot="specimen"）。單欄版型的展示變體用它。 */
export function SpecimenRows({ id, part }: { id: string; part: SpecimenPart }) {
  const rows = specimenItems(id, part);
  // 還沒有範例的段落不寫假內容，也不寫「還沒做」：整段略過
  if (rows.kind === 'later') return null;
  if (rows.kind === 'none') return <p className="px-4 py-3 text-muted-foreground">{SPECIMEN_TEXT.none}</p>;
  return rows.items.map((entry) => (
    <div key={entry.label} className="flex flex-col gap-3 px-4 py-4 not-first:border-t">
      {(entry.label || entry.note) && (
        <FieldContent data-slot="specimen-label">
          {entry.label && <FieldTitle>{entry.label}</FieldTitle>}
          {entry.note && <FieldDescription>{entry.note}</FieldDescription>}
        </FieldContent>
      )}
      <div data-slot="specimen" className="flex min-w-0 flex-wrap items-center gap-3">
        {entry.node}
      </div>
    </div>
  ));
}

/**
 * 把範例縮到卡片的範例區裡完整顯示：量出範例原本的大小，比框大就等比縮小；框的大小改變時重算。
 * 範例放在絕對定位的內層（原尺寸、左上角為縮放原點），外層 frame 的寬高寫成縮放後的大小，
 * 所以版面上占的空間就是看到的大小：置中由外面的 flex 負責，範例區的 scrollWidth 也不會被原尺寸撐大。
 */
function FitToBox({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // 子元件的 layout effect 比父元件的 ref 先執行，所以不從父元件傳 ref 進來，直接取自己的外框
    const content = inner.current;
    const sized = frame.current;
    const outer = sized?.parentElement;
    if (!outer || !content || !sized) return;
    const fit = () => {
      const style = getComputedStyle(outer);
      const availW = outer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const availH = outer.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      // 先拿掉縮放，量縮放前的實際大小。不用 offsetWidth／offsetHeight：它們四捨五入成整數，
      // 差不到 1px 的小數會讓外框比範例矮一截，範例底下的邊線被 overflow-clip 裁掉
      content.style.transform = '';
      const natural = content.getBoundingClientRect();
      const w = natural.width;
      const h = natural.height;
      const ratio = Math.min(1, availW / w, availH / h);
      const next = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
      // 縮放值與縮放後的大小是量出來的，直接寫在元素上，不經 JSX 的 style；外框的寬高進位到整數，不裁掉小數的部分
      content.style.transform = next < 1 ? `scale(${next})` : '';
      sized.style.width = `${Math.ceil(w * next)}px`;
      sized.style.height = `${Math.ceil(h * next)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={frame} className="relative shrink-0 overflow-clip">
      <div ref={inner} className="absolute top-0 left-0 w-max origin-top-left">
        {children}
      </div>
    </div>
  );
}

/** 總覽卡片上的範例：元件的範例段，不能操作（inert），只給人看，寬的元件縮小到完整顯示。沒有範例時放一句使用說明。 */
export function SpecimenPreview({ id, usage }: { id: string; usage?: string }) {
  const rows = specimenItems(id, 'example');
  // 沒有範例時放一句使用說明；說明也沒有就不出現預覽區，卡片只有名稱與說明
  if (rows.kind !== 'items' && !usage) return null;
  return (
    <div inert data-slot="specimen" className="flex h-36 items-center justify-center overflow-hidden border-b bg-background p-4">
      {rows.kind === 'items' ? <FitToBox>{rows.items[0].node}</FitToBox> : <span className="text-center text-muted-foreground">{usage}</span>}
    </div>
  );
}
