import { formatShare } from '@/lib/ownership/roster-form';
import styles from './RosterTable.module.css';

// 所有權部的唯讀表格（MIL-223 畫面段）。只顯示謄本上的列：登記次序、遮罩姓名、應有部分，
// 和一欄標示（審核台是「申請人」，物件頁是「你的這一列」）。標示用文字，不只靠顏色。
// 沒有任何關於其他共有人有沒有加入平台的資訊。

export interface RosterTableRow {
  row_no: number;
  registration_seq: string | null;
  holder_masked: string;
  share_num: number;
  share_den: number;
  share_presumed: boolean;
  /** 這一列的標示文字。沒有標示的列不傳。 */
  marker?: string;
}

export default function RosterTable({ rows, caption, markerHeading }: { rows: readonly RosterTableRow[]; caption: string; markerHeading: string }) {
  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">列</th>
            <th scope="col">登記次序</th>
            <th scope="col">遮罩姓名</th>
            <th scope="col">應有部分</th>
            <th scope="col">{markerHeading}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.row_no}>
              <th scope="row">第 {r.row_no} 列</th>
              <td>{r.registration_seq ?? '—'}</td>
              <td>{r.holder_masked}</td>
              <td>
                {formatShare(r.share_num, r.share_den)}
                {r.share_presumed && <span className={styles.note}>（謄本未寫，推定均等）</span>}
              </td>
              <td>{r.marker ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
