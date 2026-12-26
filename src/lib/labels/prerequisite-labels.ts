// 前提案件擋住這件案件時的說明（#1675）。案件列表與案件詳情用同一份，不各寫一次。

/** blockers 是擋住這件案件的全部前提，ended 是其中已經結束的。已結束的前提不會自己生效，所以不寫「等它生效」。 */
export function prerequisiteText(blockers: readonly string[], ended: readonly string[] = []): string {
  const waiting = blockers.filter((name) => !ended.includes(name));
  return [...(ended.length > 0 ? [`${ended.join('、')}已結束`] : []), ...(waiting.length > 0 ? [`等${waiting.join('、')}生效`] : [])].join('，');
}

/** 案件詳情的下一步：前提已經結束時，說明接下來能做什麼。inSigning 是這件案件還有文件在簽署中。 */
export function endedPrerequisiteNextStep(ended: readonly string[], inSigning: boolean): string {
  return `${ended.join('、')}已結束。不再進行時，${inSigning ? '先撤回簽署中的文件，再放棄案件' : '可以放棄案件'}`;
}
