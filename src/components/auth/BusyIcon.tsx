import { Spinner } from '@/components/reui/official/ui/spinner';

// 按鈕與選單裡的進行中圖示（frontend-guidance A9：不用 live region 播報載入中）。
// 官方的 Spinner 預設帶 role="status" 與 aria-label，這裡拿掉並對輔助科技隱藏；進行中由按鈕或欄位的 aria-busy 表達。
export default function BusyIcon({ inline = true }: { inline?: boolean }) {
  return <Spinner aria-hidden role={undefined} aria-label={undefined} data-icon={inline ? 'inline-start' : undefined} />;
}
