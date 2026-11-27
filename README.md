# bz-bill

Obsidian 账单清洗器：把支付宝、微信等平台导出的账单导入、查重、分类、清洗后入库。

## 开发

```powershell
npm install
npm run typecheck
npm test
node esbuild.config.mjs production
```

构建产物 `main.js` 由 esbuild 生成，不进 git。

## 仓库边界

本仓库按 BZ reader 保密协议执行：只放代码、工程配置、`manifest.json`、`README`/`LICENSE` 与 Release notes。
内部设计文档、验收报告、过程截图、真实账单样本、密钥一律不进任何 git 仓库，留在 `D:\Obsidian\bz-private\` 与本地 `samples/`（已 gitignore）。
