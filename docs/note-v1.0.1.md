# bz bill 1.0.1

社区目录预审后的合规修订：清掉全部 source code 与 CSS 的 Error，功能与 1.0.0 一致。

- 静态样式赋值改用 Obsidian 的 `setCssProps`。
- HTML/SVG 注入改用 `DOMParser` + `importNode` 的安全助手，不再直接写 `innerHTML` / `outerHTML`。
- 修正类型边界与 API 使用；`minAppVersion` 对齐到 1.8.7。

# 安装

1. 打开 **设置 → 第三方插件**，关闭安全模式。
2. 点 **浏览**，搜索 **bz bill**，安装。
3. 启用后左侧出现 bz 图标，从主面板开始。

# 反馈

问题与建议请提到 [GitHub Issues](https://github.com/yeshimei/bz-bill/issues)。
