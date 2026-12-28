---
description: "審閱租賃合約全文，用線上或紙本簽署，簽完就能下載已簽合約。"
---

# 簽署租賃合約

{% hint style="info" %}
承租人用 email 登入是過渡做法，之後改用信裡的連結，還沒上線。見[我是承租人](README.md)。
{% endhint %}

你審閱[出租人](../reference/terms.md)或業者交給你的合約全文，再用線上或紙本簽署。全部[簽署人](../reference/terms.md)簽完後，你就能下載已簽合約。

適用：承租人

## 開始前

* 出租人或業者交給你的合約全文。平台沒有合約全文的預覽。沒有時，向對方索取。
* 你能收信的 email。這個 email 必須是合約上的[承租人](../reference/terms.md) email。登入的規則見[我是承租人](README.md)。
* 一份[租賃合約](../reference/terms.md)或[轉租合約](../reference/terms.md)。兩種合約都由承租人先簽。

## 路線圖

![屋主擬約並送簽，承租人先簽，屋主後簽，合約生效後承租人確認入住點交](../assets/diagrams/flow-self-managed.svg)

圖畫的是[自己出租](../reference/terms.md)，代管與轉租時由業者[送簽](../reference/terms.md)，承租人同樣先簽。

## 步驟

兩種簽署方式對你的差別如下。由送簽的出租人或業者選，你不能選。

| 項目 | [線上簽署](../reference/terms.md) | [紙本簽署](../reference/terms.md) |
|---|---|---|
| 簽在哪裡 | 在點點簽的頁面簽署，不用登入平台 | 在紙本上簽章，再用[確認連結（紙本簽署）](../reference/terms.md)確認 |
| 你拿到什麼 | 點點簽的簽署通知，或對方轉交的連結 | 對方在系統外交給你的確認連結，7 天後失效 |
| 是不是電子簽章 | 是 | 不是，確認連結只記錄你確認或否認 |
| 審閱期 | 審閱期滿，對方就能送簽 | 平台不擋送簽 |

{% stepper %}
{% step %}
### 審閱合約全文

出租人或業者在系統外把合約全文交給你。租賃合約與轉租合約要線上簽署時，[交付日](../reference/terms.md)不算，之後至少三個[曆日](../reference/terms.md)是[審閱期](../reference/terms.md)。規則見[一份合約從開始到結束](../overview/lifecycle.md)。

對方這時在做什麼，見[自己出租房子](../owner/self-managed.md)。業者的做法，見[替屋主出租房子](../business/managed-lease.md)與[把房子轉租給承租人](../business/sublease.md)。

對方處理，送簽的時間不固定。線上簽署送簽後，[點點簽](../reference/terms.md)寄簽署通知給你。紙本簽署時，平台不寄信，對方把確認連結交給你。這時你能審閱合約全文，有疑問向對方提出。
{% endstep %}
{% step %}
### 查看案件與合約狀態

進入「我的案件」，使用[承租人端：我的案件](../roles/tenant.md)。對方送簽後，案件才出現在「我的案件」。

合約狀態顯示「等待你簽署」時，輪到你。
{% endstep %}
{% step %}
### 線上簽署時，在點點簽簽署

使用[線上簽署](../nodes/signing-online.md)：開啟簽署通知裡的連結，在點點簽的頁面簽署。你不用登入平台。沒收到通知時，向對方索取連結。

你簽完，合約狀態變成「簽署中」。租賃合約與轉租合約都由你先簽，其餘簽署人接著簽。全部簽完後合約生效。時間不固定。平台沒有另外通知你，這時你能重新整理「我的案件」，看合約狀態。
{% endstep %}
{% step %}
### 紙本簽署時，確認合約

使用[紙本簽署](../nodes/signing-paper.md)：先在紙本上簽章，再開啟對方交給你的確認連結。

核對掃描檔後，確認或否認這份合約。連結失效時，向對方索取新連結。

確認後，其他簽署人也要確認。時間不固定。平台不寄信，這時你能重新整理「我的案件」，看合約狀態。
{% endstep %}
{% step %}
### 下載已簽合約

合約狀態變成「已簽署完成」後，你就能下載已簽合約。進入「我的案件」，使用[承租人端：我的案件](../roles/tenant.md)。
{% endstep %}
{% endstepper %}

## 卡住時怎麼辦

* 登入後看不到案件。對方還沒送簽時，你看不到案件。送簽後仍看不到時，確認登入的 email，規則見[我是承租人](README.md)。
* 合約狀態顯示「已拒簽」。等對方修改合約並重新送簽，你必須重簽。
* 合約狀態顯示「已撤回」。對方[撤回](../reference/terms.md)了送簽，等對方重新送簽。

各種被擋下的情況，見[被系統擋下時怎麼辦](../reference/troubleshooting.md)。找不到答案時，聯絡平台客服，方式見[聯絡客服](../reference/contact.md)。

## 下一步

合約簽完後，案件進入生效中。

<table data-view="cards"><thead><tr><th></th><th></th><th data-hidden data-card-target data-type="content-ref"></th></tr></thead><tbody><tr><td><strong>處理入住、報修與退租</strong></td><td>確認入住點交，租期中報修，退租時確認退租點交</td><td><a href="tenancy.md">tenancy.md</a></td></tr></tbody></table>

## 相關文章

* [我是承租人](README.md)
* [一份合約從開始到結束](../overview/lifecycle.md)
* [名詞表](../reference/terms.md)
* [聯絡客服](../reference/contact.md)
