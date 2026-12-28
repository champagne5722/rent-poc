import Link from 'next/link';

/** 案件已結束、這筆錢要記到續約案件時的連結（#1781）。 */
export function RenewalCaseLink({ caseId }: { caseId: string }) {
  return (
    <Link href={`/cases/${encodeURIComponent(caseId)}`} className="text-foreground underline underline-offset-2">
      前往續約案件
    </Link>
  );
}
