import { Tag } from 'antd';
import { toneTagColor } from '@/lib/status-presentation';
import { proxyTag, type ProxyRequestView } from '@/lib/proxy-requests/proxy-request-view';

// 代辦申請的階段標籤（MIL-258 畫面段甲）。文字取自 stage.ts 的四個階段。申請已失效或已送出後，沿用申請本身的狀態名稱。
// 只顯示業者本來就讀得到的階段，不顯示屋主有沒有開過連結。

export default function ProxyStageTag({ request }: { request: Pick<ProxyRequestView, 'stage' | 'status' | 'stage_label'> }) {
  const { label, tone } = proxyTag(request);
  return <Tag color={toneTagColor(tone)}>{label}</Tag>;
}
