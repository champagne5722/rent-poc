---
description: "你直接和承租人簽租賃合約，合約生效後做入住點交。"
---

# 自己出租房子

你直接和[承租人](../reference/terms.md)簽[租賃合約](../reference/terms.md)。合約生效後，你就能做入住[點交](../reference/terms.md)。

適用：屋主

## 開始前

* 一個通過[核對](../reference/terms.md)的[物件](../reference/terms.md)。沒有時，見[在平台登錄房子](start.md)。
* 你在組織的角色是管理員或業務人員。沒有時，請組織的管理員調整，見[成員](../roles/members.md)。
* 承租人的姓名與 email。
* 房子有[共有人](../reference/terms.md)時，[送簽](../reference/terms.md)前必須備齊[共有人同意書](../reference/terms.md)。做法見[出租共有的房子](co-owned.md)。

## 路線圖

![屋主擬約並送簽，承租人先簽，屋主後簽，合約生效後屋主送出入住點交](../assets/diagrams/flow-self-managed.svg)

## 步驟

{% stepper %}
{% step %}
### 建立案件

進入「物件」，使用[建立案件](../cases/create.md)，替[租賃單位](../reference/terms.md)建立租賃案件。入口在物件列展開後的租賃單位列。

你送簽後，承租人就看得到案件。
{% endstep %}
{% step %}
### 擬約並記錄交付日

建立案件後，系統帶你進入建約精靈。使用[建立合約與審閱期](../contracts/drafting.md)填完合約，並記錄[交付日](../reference/terms.md)。要回到草稿時，進入「案件」，使用「前往目前合約」。

線上簽署前，交付日必須滿[審閱期](../reference/terms.md)。規則見[一份合約從開始到結束](../overview/lifecycle.md)。你也能在「簽署」頁籤記錄交付日。用「交付契約全文的日期」卡片。
{% endstep %}
{% step %}
### 送簽

進入「案件」，使用「前往目前合約」，再使用[線上簽署](../nodes/signing-online.md)送簽。順序是承租人先簽，你後簽。

也能改用[紙本簽署](../nodes/signing-paper.md)。這時雙方在紙本簽章，你上傳掃描檔。再把[確認連結（紙本簽署）](../reference/terms.md)交給承租人。

承租人簽署的時間不固定。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)看簽署進度。承租人怎麼簽，見[簽署租賃合約](../tenant/signing.md)。
{% endstep %}
{% step %}
### 簽署租賃合約

輪到你時，[點點簽](../reference/terms.md)會寄簽署通知給你。進入「案件」，使用「前往目前合約」，再使用[線上簽署](../nodes/signing-online.md)簽署。你簽完，租賃合約生效。

租金與押金由你與承租人在系統外收付。平台不經手款項，見[系統外要自己處理的事](../reference/not-in-scope.md)。
{% endstep %}
{% step %}
### 建立入住點交

進入「案件」，使用[點交與點交證明](../nodes/handover.md)。記錄電表、瓦斯表與設備狀態。再送出給承租人確認。[自己出租](../reference/terms.md)沒有[點交證明](../reference/terms.md)，承租人確認即完成。

承租人確認的時間不固定。這時你能進入「案件」，使用[查看案件與進度](../cases/progress.md)看點交的狀態。承租人標示不同意時，你會收到[站內通知](../reference/terms.md)，看法見[查看通知](../modules/notifications.md)。送出 7 天後承租人還沒確認，你也會收到站內通知。

有[共同承租人](../reference/terms.md)時，在[案件成員](../reference/terms.md)加入對方。他們也要確認。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 畫面顯示「物件尚未通過平台的文件核對」。你先完成核對，見[在平台登錄房子](start.md)。
* 畫面顯示「共有人的同意還沒達到門檻，目前無法送簽」。見[出租共有的房子](co-owned.md)。
* 畫面顯示「審閱期還沒滿，最早 M 月 D 日能送簽。」你等[可簽日](../reference/terms.md)，或改用[紙本簽署](../nodes/signing-paper.md)。
* 承租人一直不簽。系統不偵測簽署逾期。你必須[撤回](../reference/terms.md)合約。再複製為新草稿，見[線上簽署](../nodes/signing-online.md)。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

租賃合約生效後，房子進入出租中。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>處理出租後的點交、修繕與退租</strong></td><td>租期中與退租時要處理的事</td><td><a href="after-letting.md">after-letting.md</a></td></tr><tr><td><strong>看案件進度</strong></td><td>在案件看合約與案件的狀態</td><td></td></tr></tbody></table>

## 相關文章

* [我是屋主](README.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [簽署租賃合約](../tenant/signing.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
