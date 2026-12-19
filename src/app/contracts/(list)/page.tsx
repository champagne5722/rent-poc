import { redirect } from 'next/navigation';

// 舊的合約列表網址（#955）：合約是案件底下的文件，列表改在案件列表。書籤與外部連結導到 /cases。
export default function ContractsPage() {
  redirect('/cases');
}
