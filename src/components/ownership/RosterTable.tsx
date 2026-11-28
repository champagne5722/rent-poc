import { Fragment } from 'react';
import type { RegistrationReason } from '@/lib/ownership/roster';
import { formatShare, hasRegistrationData } from '@/lib/ownership/roster-form';
import RegistrationFacts from './RegistrationFacts';
import styles from './RosterTable.module.css';

// 所有權部的唯讀表格（MIL-223 畫面段）。只顯示謄本上的列：登記次序、遮罩姓名、應有部分，
// 和一欄標示（審核台是「申請人」，物件頁是「你的這一列」）。標示用文字，不只靠顏色。
// 沒有任何關於其他共有人有沒有加入平台的資訊。
// 傳 registration 時，每一列下面多一行登記日期、原因發生日期、登記原因（MIL-237 畫面段）。不傳時與原本完全相同。

export interface RosterTableRow {
  row_no: number;
  registration_seq: string | null;
  holder_masked: string;
  share_num: number;
  share_den: number;
  share_presumed: boolean;
  /** 這一列的標示文字。沒有標示的列不傳。 */
  marker?: string;
  /** 登記日期、原因發生日期、登記原因與「其他」的文字（MIL-237）。沒記錄是 null。表格有傳 registration 時才顯示。 */
  registered_on?: string | null;
  cause_occurred_on?: string | null;
  registration_reason?: RegistrationReason | null;
  registration_reason_other?: string | null;
  /** 這一列沒有登記資料時，顯示「未記錄」。不傳或 false 時，沒有值的列不顯示這一行。 */
  showUnrecorded?: boolean;
}

export interface RosterTableProps {
  rows: readonly RosterTableRow[];
  caption: string;
  markerHeading: string;
  /** 顯示每一列的登記資料。 */
  registration?: boolean;
}

export default function RosterTable({ rows, caption, markerHeading, registration = false }: RosterTableProps) {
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
          {rows.map((r) => {
            const showFacts = registration && (r.showUnrecorded === true || hasRegistrationData(r));
            return (
              <Fragment key={r.row_no}>
                <tr className={showFacts ? styles.hasFacts : undefined}>
                  <th scope="row">第 {r.row_no} 列</th>
                  <td>{r.registration_seq ?? '—'}</td>
                  <td>{r.holder_masked}</td>
                  <td>
                    {formatShare(r.share_num, r.share_den)}
                    {r.share_presumed && <span className={styles.note}>（謄本未寫，推定均等）</span>}
                  </td>
                  <td>{r.marker ?? ''}</td>
                </tr>
                {showFacts && (
                  <tr className={styles.factsRow}>
                    <td colSpan={5}>
                      <RegistrationFacts
                        rowNo={r.row_no}
                        registeredOn={r.registered_on}
                        causeOccurredOn={r.cause_occurred_on}
                        reason={r.registration_reason}
                        reasonOther={r.registration_reason_other}
                        showUnrecorded={r.showUnrecorded === true}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
