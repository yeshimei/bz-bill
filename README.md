<div align="center">
  <img src="docs/images/mark.svg" width="76" height="76" alt="">
  <h1>bz bill</h1>
  <p><b>AI 记账本，更快、更准，更懂你。</b><br>
  <sub>多平台流水，自动查重、审核与归类、认商户、标注分歧、截图速记，多维统计，AI 建议。</sub></p>

  <p>
    <a href="https://obsidian.md"><img src="https://img.shields.io/badge/OBSIDIAN-%E2%89%A5%201.8.7-8a6a3a?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7+"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases/latest"><img src="https://img.shields.io/github/v/release/yeshimei/bz-bill?style=flat-square&label=VERSION&labelColor=1f1f1e&color=6a6861" alt="版本"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases"><img src="https://img.shields.io/github/downloads/yeshimei/bz-bill/total?style=flat-square&label=DOWNLOADS&labelColor=1f1f1e&color=6d8795" alt="下载量"></a>
    <img src="https://img.shields.io/badge/PLATFORM-DESKTOP%20%2B%20MOBILE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="桌面 + 移动">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yeshimei/bz-bill?style=flat-square&label=LICENSE&labelColor=1f1f1e&color=5f7f57" alt="GPL-3.0"></a>
  </p>

  <p>
    <a href="https://github.com/yeshimei/bz"><img src="https://img.shields.io/badge/BZ-%E5%85%A8%E8%83%BD%E5%B0%8F%E7%AB%99-7c3aed?style=flat-square&labelColor=1f1f1e" alt="BZ：全能小站"></a>
    <a href="https://github.com/yeshimei/bz-reader"><img src="https://img.shields.io/badge/BZ%20READER-%E9%AB%98%E9%A2%9C%E5%80%BC%E9%98%85%E8%AF%BB%E5%99%A8-8a6a3a?style=flat-square&labelColor=1f1f1e" alt="BZ Reader：高颜值阅读器"></a>
    <a href="https://github.com/yeshimei/bz-review"><img src="https://img.shields.io/badge/BZ%20REVIEW-AI%20%E5%88%B6%E5%8D%A1%E5%A4%8D%E4%B9%A0-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Review：AI 制卡复习"></a>
    <a href="https://github.com/yeshimei/bz-home"><img src="https://img.shields.io/badge/BZ%20HOME-%E8%B6%85%E7%BA%A7%E9%A6%96%E9%A1%B5-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Home：超级首页"></a>
  </p>

  <p><sub><a href="https://www.bilibili.com/video/BV1kuyNzmESf">视频教程</a> · QQ 群 1130883117 · <a href="#support">支持作者</a></sub></p>

  <p><sub><b>简体中文</b> · <a href="#english">English</a></sub></p>
</div>

<p align="center">
  <img src="docs/images/intro.gif" alt="bz bill 片头：把流水洗干净，更快更准更懂你">
</p>

<p align="center">
  <img src="docs/images/home-desktop-light.webp" alt="首页：本月概览、四个入口、最近记的">
</p>

<p align="center"><b>账单 · 按日分组 · 搜索与筛选 · 点行改账</b></p>

<p align="center">
  <img src="docs/images/bills-desktop-light.webp" alt="账单页：按日分组，搜索、方向与分类筛选，点行改账">
</p>

<p align="center"><b>审核 · 四档分色 · 整组确认 · 逐笔改分类</b></p>

<p align="center">
  <img src="docs/images/review-desktop-light.webp" alt="审核页：绿区已自动分好类，黄区逐笔确认，底部一键入库">
</p>

<p align="center"><b>分析 · 花在哪、花给谁、固定支出、收支构成</b></p>

<p align="center">
  <img src="docs/images/insight-desktop-light.webp" alt="分析页：净支出、支出与收入、分类占比、日均">
</p>

<p align="center"><b>AI 对话 · 数字本地算好，模型只解释和给建议</b></p>

<p align="center">
  <img src="docs/images/chat-desktop-light.webp" alt="AI 对话页：提问后给出分类图表与建议，数字由本地统计算出">
</p>

<p align="center"><b>删除都有二次确认，和整页同一套样式</b></p>

<p align="center">
  <img src="docs/images/confirm-desktop-light.webp" alt="删除账单的确认弹窗：红底删除按钮，取消在左">
</p>

<p align="center"><b>移动端 · 亮色与暗色</b></p>

<p align="center">
  <img src="docs/images/home-mobile-light.webp" width="288" alt="移动端首页，亮色">
  &nbsp;&nbsp;
  <img src="docs/images/home-mobile-dark.webp" width="288" alt="移动端首页，暗色">
</p>

## 安装

在社区市场安装（首次上架审核通过后可见）：

1. 打开 **设置 → 第三方插件**，关闭安全模式。
2. 点 **浏览**，搜索 **bz bill**，安装。
3. 启用后左侧出现 bz 图标，从「主面板」开始。

审核期间或搜不到时，用 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 添加本仓库，或手动下载 Release 里的 `main.js`、`manifest.json`、`styles.css`，放进 `<你的库>/.obsidian/plugins/bz-bill/` 后启用。

## 它解决什么问题

平台导出的账单是一张流水：一行一笔，字段各不相同，同一笔钱在支付宝、微信、银行各出现一次。直接扔进库，只会得到三份重复的表格。

bz bill 不做「记账 App」的事，它只做一件事：**把流水洗干净**。

- **跨源归一**：支付宝、微信、银行、美团京东等平台的字段先归到同一套模型，再谈统计。
- **增量不重复**：同一笔账单反复导入不会变成三份，重复导入会被拦下。
- **可回滚**：每次导入是一批，可以整批撤销；账目可以删，重新导入同一份还能补回来。

## 功能

| 类别 | 功能 | 基础版 | 高级版 |
|---|:---|:---:|:---:|
| **导入与清洗** | 支付宝 / 微信 / 银行 / CSV·XLSX·OFX<br><sub>支付宝交易明细与记账本、微信、银行，及通用表格</sub> | ✓ | ✓ |
|  | 导入预览与列映射<br><sub>可改列映射、日期顺序、正负号、小数逗号与分隔符</sub> | ✓ | ✓ |
|  | 自定义来源与列映射<br><sub>保存列映射与日期、正负号、小数规则，下次自动识别</sub> | ✓ | ✓ |
|  | 账单信箱自动导入<br><sub>监听文件夹，可接 AI 认商户</sub> | ✓ | ✓ |
|  | 三级查重与重复导入防护<br><sub>重复导入会提示并挡下，不重复入账</sub> | ✓ | ✓ |
|  | 重导变更审阅<br><sub>金额、方向、状态变更逐条应用或忽略；状态变退款补冲销</sub> | ✓ | ✓ |
|  | 退款配对与净额统计<br><sub>平台单号 + 商家/商户单号强配；跨月、多笔部分退款自动冲销</sub> | ✓ | ✓ |
|  | 冲突笔标红 | ✓ | ✓ |
|  | 外币不混算<br><sub>原币展示，未折算金额不计入本位币合计</sub> | ✓ | ✓ |
| **审核** | 四档分色与置信度 | ✓ | ✓ |
|  | 整组确认与逐笔改分类<br><sub>一组只看一次，展开仍可逐笔改</sub> | ✓ | ✓ |
|  | 自动判定绿区<br><sub>账户划转、平台噪音、收款码、单边小额往来自动归类</sub> | ✓ | ✓ |
|  | 往来分组卡片<br><sub>账户划转、红包、收款码、个人往来按组给口径</sub> | ✓ | ✓ |
|  | 审核时改字段<br><sub>入库前改金额、日期、商户、流向、分类、备注</sub> | ✓ | ✓ |
|  | 记住这个商户<br><sub>分类 / 删留 / 改商户名；基础版 50 条 · 高级版不限</sub> | 部分 | ✓ |
|  | 坏行列表：哪行没看懂 | ✓ | ✓ |
|  | AI 认商户<br><sub>按商户聚合批量问，结果缓存</sub> | — | ✓ |
|  | AI 复核整批<br><sub>只标分歧，不覆盖已选</sub> | — | ✓ |
| **账单** | 日 / 月 / 年三视图 | ✓ | ✓ |
|  | 搜索与多条件筛选<br><sub>方向、分类、报销、付款方式等</sub> | ✓ | ✓ |
|  | 详情编辑与批量改分类<br><sub>含批量改付款方式</sub> | ✓ | ✓ |
|  | 删除二次确认、重新导入补回 | ✓ | ✓ |
|  | 已忽略账单可恢复<br><sub>可搜索、按原因查看、批量恢复</sub> | ✓ | ✓ |
|  | 报销垫付标记<br><sub>待报销 / 已报销与筛选；账龄分析在高级版</sub> | ✓ | ✓ |
|  | 备注与标签<br><sub>给账单加备注、标签</sub> | ✓ | ✓ |
| **分析** | 统计区间 | ✓ | ✓ |
|  | 净支出 / 支出 / 收入 / 日均 | ✓ | ✓ |
|  | 分类占比 | ✓ | ✓ |
|  | 商户排行 | ✓ | ✓ |
|  | 月度走势与收支构成 | ✓ | ✓ |
|  | 订阅识别<br><sub>基础版列前 3 条 · 高级版完整清单</sub> | 部分 | ✓ |
|  | 值得注意<br><sub>基础版 4 类 · 高级版 10 类</sub> | 部分 | ✓ |
|  | 本月预测<br><sub>月底会花到多少</sub> | — | ✓ |
|  | 金额结构<br><sub>笔数分布、中位数、大额占比</sub> | — | ✓ |
|  | 周内与月内节律<br><sub>周几、发薪日前后</sub> | — | ✓ |
|  | 商户深度<br><sub>均价、复购间隔、趋势</sub> | — | ✓ |
|  | 分类漂移<br><sub>同比结构变了什么</sub> | — | ✓ |
|  | 消费集中度 | — | ✓ |
|  | 报销账龄 | — | ✓ |
|  | 全年日历热力图 | — | ✓ |
| **录入** | 手动记一笔<br><sub>商户历史联想，可关联原支出记退款</sub> | ✓ | ✓ |
|  | 截图记一笔<br><sub>多图识别、原图留档，草稿仍进审核</sub> | — | ✓ |
| **数据** | 本地 JSONL 账本<br><sub>自己的文件，自己看</sub> | ✓ | ✓ |
|  | 备份与恢复<br><sub>zip 备份恢复，自动轮换</sub> | ✓ | ✓ |
|  | 按批撤销最近 8 次导入 | ✓ | ✓ |
|  | 账户余额推算<br><sub>按付款方式归档，期初基准推算余额</sub> | ✓ | ✓ |
|  | 数据目录可迁移<br><sub>账本与附件目录可改，支持迁移</sub> | ✓ | ✓ |
|  | 分类与付款方式管理<br><sub>自建二级分类、付款方式增改停删</sub> | ✓ | ✓ |
|  | 首页模块开关<br><sub>首页概览与模块显隐可配置</sub> | ✓ | ✓ |
|  | 账目可追溯<br><sub>来源、批次、原始单号、退款关联</sub> | ✓ | ✓ |
| **输出与 AI** | CSV / JSON / Markdown 导出<br><sub>当前视图或全库导出</sub> | ✓ | ✓ |
|  | 月报生成<br><sub>最近一个月写成 Markdown 月报，落 账单/报告</sub> | ✓ | ✓ |
|  | 多模型接入<br><sub>DeepSeek / OpenAI / Claude / Gemini / Ollama / LM Studio / 自定义端点</sub> | — | ✓ |
|  | 账本问答<br><sub>流式回答、会话历史、内嵌图表；数字本地算</sub> | — | ✓ |

合计：基础版 38 项，高级版 54 项（「部分」不计入合计）。

## 付费说明

基础版永久免费。高级版需要付费购买激活码：[购买页面](https://wzyp.cn/shop/IFCEI5I3)，具体价格以该页面为准。

- 激活码在 **设置 → 授权** 里填入；签名在本地验算，激活时联网核对一次停用名单，之后可离线使用。
- 不绑定设备数：换电脑或手机时，在新设备的同一位置再填一次即可。
- 桌面端与移动端是同一个包，买一次两边都能用。
- 高级版解锁 AI 相关功能、截图记一笔和更深入的分析；导入、查重、审核、账单、导出、备份等清洗链路在基础版全部可用。

## 它怎么判断重复

1. **强 ID**：平台单号（微信交易单号、支付宝订单号、银行流水号）。有就优先信它。
2. **指纹**：没有单号时，用「时间 + 金额 + 收支方向 + 归一化后的商户」算一个指纹。
3. **模糊**：时间在同一窗口、金额相同、商户名相似，列为候选交给审核页判断。

同一笔账单反复导入不会重复入账；退款单独成行，但会与原消费配对，统计时冲减。

## 数据存在哪

```
<你的库>/bz-bill/
  storage/txns/YYYY-MM.jsonl       账目，一行一笔
  storage/pending/<batchId>.jsonl  待审核的批次
  storage/batches.jsonl            导入批次
  storage/raw/<batchId>.jsonl      该批原始行（给「保留天数」清理）
  storage/rules.jsonl              商户规则
  storage/categories.jsonl         自定义分类
  storage/index/fingerprints.txt   去重索引，启动时从 JSONL 重建
  backup/bz-bill-YYYYMMDDHHmm.zip  账本备份，可单独拷走
```

- 附属文件默认放库内 `bz-bill-attachments/`（截图、收据），路径可改。
- 备份 zip 默认写进库内 `bz-bill/backup/`，可随 vault 同步，也可以单独拷走。
- 导出的 Markdown 写在库内 `账单/`，月报在 `账单/报告/`。

## 网络与隐私

无需账号，笔记与配置都保存在你自己的库里。少数功能需要联网，其余离线可用。

## AI 怎么工作

- **只建议，不写库**：AI 认商户、认截图、标分歧，最终写库的是确定性代码；模型出错不会污染账本。
- **一个模型**：认商户、读截图、回答账本问题都用同一套配置（端点 + Key + 模型名），少一个配错的地方。
- **缓存**：同一商户只问一次，结果按商户名缓存，重复导入不重复花钱。
- **可以完全不用**：不填 Key，审核、账单、统计、导出照常可用，只是没有 AI 辅助。

## 界面语言

跟随 Obsidian 的语言，也可以在 **设置 → 通用 → 界面语言** 里手动指定简体中文或 English。切换后当前面板立即重绘。

## 常见问题

- **支持哪些平台？** 支付宝、微信、银行流水，以及美团、京东、淘宝、抖音等通用表格；认不出列的可以在导入预览里手动映射。
- **会改我的 Obsidian 笔记吗？** 不会。插件只写自己的数据目录和你主动导出的 `账单/`。
- **能和其他记账插件一起用吗？** 能。bz bill 不接管 Obsidian 的任何原生视图，数据也不和别的插件共享。
- **换电脑怎么办？** 库同步过去，账本跟着走；备份 zip 也可以单独拷。
- **手机上要单独装吗？** 不用，同一个包，桌面与移动都在。
- **设置里的「授权」是付费吗？** 基础版永久免费，不需要激活码；高级版解锁 AI 与深度分析，见上面的「付费说明」。

## 插件推荐

- [bz](https://github.com/yeshimei/bz) —— 日记、备忘，收藏，归物、读书观影、游戏、剪藏、番茄钟，复习、安全加密（密码本+保险库），ai知识库（知识盒+第二大脑），工具坞，还有一只桌宠猫
- [bz Reader](https://github.com/yeshimei/bz-reader) —— 把 Obsidian 变成一个能读书的地方。桌面端 + 移动端、多格式（包括 PDF，漫画），多语言、AI 锚定追问 / 全书问答 / 语义搜索 / 知识库、离线听书、双链，统计，数据全部本地。
- [bz Review](https://github.com/yeshimei/bz-review) —— bz review 把制卡、整卡交给 AI，让你专注阅读与复习。内置 FSRS 间隔重复算法，依据记忆稳定性动态排期，并按你的复习记录自适应拟合参数。用更少的复习次数，记得更牢。

<a name="support" id="support"></a>

## 支持作者

<p align="center">
  <img src="src/ui/assets/reward-code.png" width="230" alt="微信赞赏码">
</p>

<p align="center"><sub>微信扫一扫，请作者喝杯咖啡</sub></p>

插件的开发、维护都是作者一个人在做。如果它帮你省下了对账的时间，给这个仓库点个 star。

打赏后会出现在 bz 所有插件的感谢名单里（插件里走 设置 → 支持作者 就能看到）。

**成为赞助人：[点击这里](https://wzyp.cn/shop/IFCEI5I3)**

## 开发

```powershell
npm install
npm run typecheck
npm test
node esbuild.config.mjs production
```

构建产物 `main.js` 由 esbuild 生成，不进 git。报告、截图、真实账单样本留在 `D:\Obsidian\bz-private\` 与本地 `samples/`（已 gitignore）。

## 许可

本项目以 [GPL-3.0](LICENSE) 许可发布。

内置品牌图标取自 [Simple Icons](https://simpleicons.org)（CC0 1.0）与 Arcticons（CC BY-SA 4.0）等 Iconify 集合；品牌名称与图形商标归各公司所有，仅用于识别商户。

---

<a name="english" id="english"></a>

## English

<div align="center">
  <img src="docs/images/mark.svg" width="76" height="76" alt="">
  <h1>bz bill</h1>
  <p><b>An AI ledger — faster, sharper, more in tune with you.</b><br>
  <sub>Multi-platform transaction feeds: automatic duplicate checks, review and categorisation, merchant recognition, disagreement flags, screenshot capture, multi-dimensional stats and AI advice.</sub></p>

  <p>
    <a href="https://obsidian.md"><img src="https://img.shields.io/badge/OBSIDIAN-%E2%89%A5%201.8.7-8a6a3a?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 1.8.7+"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases/latest"><img src="https://img.shields.io/github/v/release/yeshimei/bz-bill?style=flat-square&label=VERSION&labelColor=1f1f1e&color=6a6861" alt="Version"></a>
    <a href="https://github.com/yeshimei/bz-bill/releases"><img src="https://img.shields.io/github/downloads/yeshimei/bz-bill/total?style=flat-square&label=DOWNLOADS&labelColor=1f1f1e&color=6d8795" alt="Downloads"></a>
    <img src="https://img.shields.io/badge/PLATFORM-DESKTOP%20%2B%20MOBILE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="Desktop + mobile">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/yeshimei/bz-bill?style=flat-square&label=LICENSE&labelColor=1f1f1e&color=5f7f57" alt="GPL-3.0"></a>
  </p>

  <p>
    <a href="https://github.com/yeshimei/bz"><img src="https://img.shields.io/badge/BZ-ALL%20IN%20ONE-7c3aed?style=flat-square&labelColor=1f1f1e" alt="BZ: all in one"></a>
    <a href="https://github.com/yeshimei/bz-reader"><img src="https://img.shields.io/badge/BZ%20READER-BEAUTIFUL%20READER-8a6a3a?style=flat-square&labelColor=1f1f1e" alt="BZ Reader: a beautiful reader"></a>
    <a href="https://github.com/yeshimei/bz-review"><img src="https://img.shields.io/badge/BZ%20REVIEW-AI%20FLASHCARDS-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Review: AI flashcards"></a>
    <a href="https://github.com/yeshimei/bz-home"><img src="https://img.shields.io/badge/BZ%20HOME-SUPER%20HOME%20PAGE-5f7f57?style=flat-square&labelColor=1f1f1e" alt="BZ Home: the super home page"></a>
  </p>

  <p><sub>QQ group 1130883117 · <a href="#support">Support the author</a></sub></p>

  <p><sub><a href="README.md">简体中文</a> · <b>English</b></sub></p>
</div>

<p align="center">
  <img src="docs/images/en/intro.gif" alt="bz bill intro: clean the ledger — faster, sharper, more you">
</p>

<p align="center">
  <img src="docs/images/en/home-desktop-light.webp" alt="Overview: this month's spend, four entry points and recent entries">
</p>

<p align="center"><b>Bills · group by day · search and filter · tap a row to edit</b></p>

<p align="center">
  <img src="docs/images/en/bills-desktop-light.webp" alt="Bills: grouped by day, search and filters, tap a row to edit">
</p>

<p align="center"><b>Review · four colour-coded tiers · confirm by group · recategorise row by row</b></p>

<p align="center">
  <img src="docs/images/en/review-desktop-light.webp" alt="Review: green auto-accepted, yellow needs a category, commit at the bottom">
</p>

<p align="center"><b>Insights · where it went, who got it, recurring spend, composition</b></p>

<p align="center">
  <img src="docs/images/en/insight-desktop-light.webp" alt="Insights: net spend, income and expense, category breakdown, daily average">
</p>

<p align="center"><b>AI chat · numbers computed locally, the model only explains and advises</b></p>

<p align="center">
  <img src="docs/images/en/chat-desktop-light.webp" alt="AI chat: a question answered with locally computed charts and advice">
</p>

### Installation

Install from the community directory (visible once the initial review passes):

1. Open **Settings → Community plugins** and turn off Restricted mode.
2. Click **Browse**, search for **bz bill**, and install.
3. Enable it — a bz icon appears in the left ribbon; start from the dashboard.

While the review is pending, install with [BRAT](https://github.com/TfTHacker/obsidian42-brat), or download `main.js`, `manifest.json` and `styles.css` from the Release and place them in `<your vault>/.obsidian/plugins/bz-bill/`, then enable the plugin.

### What it does

Platform exports are raw transaction lists, and the same payment shows up in Alipay, WeChat and your bank. bz bill does not try to be a bookkeeping app; it cleans the stream:

- **Normalise across sources** — every platform's columns map onto one model before any stats are computed.
- **Incremental, never duplicated** — re-importing the same export does not double your ledger; duplicate imports are caught.
- **Rollback by design** — each import is a batch you can undo, and a deleted entry comes back when you re-import the same bill.

### Features

| Group | Feature | Free | Pro |
|---|:---|:---:|:---:|
| **Import & cleanup** | Alipay / WeChat / bank / CSV·XLSX·OFX<br><sub>Alipay transaction details and cashbook, WeChat, banks, generic sheets</sub> | ✓ | ✓ |
|  | Import preview and column mapping<br><sub>edit column mapping, date order, signs, decimal comma, delimiter</sub> | ✓ | ✓ |
|  | Custom sources and column mapping<br><sub>saves column mapping plus date, sign and decimal rules for next time</sub> | ✓ | ✓ |
|  | Auto-import from the inbox folder<br><sub>watches a folder; optional AI merchant naming</sub> | ✓ | ✓ |
|  | Three-tier dedupe and duplicate-import guard<br><sub>repeat imports are flagged instead of added twice</sub> | ✓ | ✓ |
|  | Re-import change review<br><sub>apply or ignore amount, direction and status changes; refund status adds an offset</sub> | ✓ | ✓ |
|  | Refund pairing and net totals<br><sub>platform order ID + merchant order ID matching; cross-month and partial refunds offset automatically</sub> | ✓ | ✓ |
|  | Conflicting rows flagged in red | ✓ | ✓ |
|  | No mixing currencies<br><sub>shown in original currency; unconverted amounts stay out of base-currency totals</sub> | ✓ | ✓ |
| **Review** | Four-tier colouring and confidence | ✓ | ✓ |
|  | Confirm a whole group, recategorise per row<br><sub>one review per group, still editable row by row</sub> | ✓ | ✓ |
|  | Auto-reviewed green zone<br><sub>transfers, platform noise, payment QR codes and small one-sided items classified automatically</sub> | ✓ | ✓ |
|  | Counterparty group cards<br><sub>transfers, red packets, payment QR codes and personal flows grouped with one decision</sub> | ✓ | ✓ |
|  | Edit fields during review<br><sub>change amount, date, merchant, direction, category or note before import</sub> | ✓ | ✓ |
|  | Remember this merchant<br><sub>category / keep or drop / merchant rename; Free: 50 rules, Pro: unlimited</sub> | Partial | ✓ |
|  | Bad-row list: which line we could not read | ✓ | ✓ |
|  | AI merchant naming<br><sub>batched per merchant, results cached</sub> | — | ✓ |
|  | AI review of a whole batch<br><sub>flags disagreements only</sub> | — | ✓ |
| **Bills** | Day / month / year views | ✓ | ✓ |
|  | Search and multi-condition filters<br><sub>direction, category, reimbursement, payment method and more</sub> | ✓ | ✓ |
|  | Detail editing and batch recategorising<br><sub>includes batch payment-method editing</sub> | ✓ | ✓ |
|  | Delete confirmation, re-import to restore | ✓ | ✓ |
|  | Restore ignored bills<br><sub>searchable, view by reason, restore in bulk</sub> | ✓ | ✓ |
|  | Reimbursement markers<br><sub>pending / reimbursed and filtering; ageing analysis is Pro</sub> | ✓ | ✓ |
|  | Notes and tags<br><sub>add notes and tags to bills</sub> | ✓ | ✓ |
| **Analysis** | Date range | ✓ | ✓ |
|  | Net spend / expense / income / daily average | ✓ | ✓ |
|  | Category share | ✓ | ✓ |
|  | Merchant ranking | ✓ | ✓ |
|  | Monthly trend and income/expense mix | ✓ | ✓ |
|  | Subscription detection<br><sub>free: top 3 · Pro: full list</sub> | Partial | ✓ |
|  | Worth a look<br><sub>free: 4 kinds · Pro: 10 kinds</sub> | Partial | ✓ |
|  | Month forecast<br><sub>where this month is heading</sub> | — | ✓ |
|  | Amount structure<br><sub>count buckets, median, largest share</sub> | — | ✓ |
|  | Weekly and monthly rhythm<br><sub>weekday, before/after payday</sub> | — | ✓ |
|  | Merchant depth<br><sub>average ticket, repurchase gap, trend</sub> | — | ✓ |
|  | Category drift<br><sub>what changed against last year</sub> | — | ✓ |
|  | Spend concentration | — | ✓ |
|  | Reimbursement ageing | — | ✓ |
|  | Year-long calendar heatmap | — | ✓ |
| **Entry** | Add one by hand<br><sub>merchant history suggestions; link an original expense as a refund</sub> | ✓ | ✓ |
|  | Add one from a screenshot<br><sub>multi-image recognition, original image kept, drafts still go to review</sub> | — | ✓ |
| **Data** | Local JSONL ledger<br><sub>your own plain files</sub> | ✓ | ✓ |
|  | Backup and restore<br><sub>zip backup and restore, automatic rotation</sub> | ✓ | ✓ |
|  | Undo the last 8 imports, batch by batch | ✓ | ✓ |
|  | Account balance projection<br><sub>grouped by payment method; opening balances project balances</sub> | ✓ | ✓ |
|  | Movable data folder<br><sub>ledger and attachment folders can be changed and moved</sub> | ✓ | ✓ |
|  | Category and payment-method management<br><sub>create subcategories; add, edit, disable or delete payment methods</sub> | ✓ | ✓ |
|  | Home module toggles<br><sub>home overview and module visibility configurable</sub> | ✓ | ✓ |
|  | Traceable records<br><sub>source, batch, original order ID, refund link</sub> | ✓ | ✓ |
| **Output & AI** | CSV / JSON / Markdown export<br><sub>export the current view or the whole ledger</sub> | ✓ | ✓ |
|  | Monthly report<br><sub>writes the last month as a Markdown report into the reports folder</sub> | ✓ | ✓ |
|  | Multiple AI providers<br><sub>DeepSeek / OpenAI / Claude / Gemini / Ollama / LM Studio / custom endpoint</sub> | — | ✓ |
|  | Ask the ledger<br><sub>streaming answers, chat history, inline charts; numbers computed locally</sub> | — | ✓ |

Total: Free 38 items, Pro 54 items (partial rows count toward neither total).

### Paid features

The Basic tier is free forever. A Pro licence unlocks AI features, screenshot entry and deeper analysis: [purchase page](https://wzyp.cn/shop/IFCEI5I3).

- Paste the code in **Settings → Licence**. The signature is verified locally; activation checks a public revocation list once, then works offline.
- No device limit — enter the same code again on a new machine.
- One build covers desktop and mobile.

Import, dedupe, review, bills, export and backup stay free in the Basic tier.

### Network and privacy

No account is needed. Your notes, settings and data stay in your own vault. A few features go online; everything else works offline.

### Licence

[GPL-3.0](LICENSE).

Built-in brand icons come from [Simple Icons](https://simpleicons.org) (CC0 1.0), Arcticons (CC BY-SA 4.0) and other Iconify sets. Brand names and logos are trademarks of their respective owners and are used only to identify merchants.
