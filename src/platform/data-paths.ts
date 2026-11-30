/**
 * 插件数据在库内的位置。
 *
 * 为什么放库根 `bz-bill/` 而不是 `.obsidian/plugins/bz-bill/`：
 *   1. 很多同步方案默认跳过配置目录，账本跟着丢；
 *   2. 换版本 / 重装插件时，插件目录容易被一起清掉；
 *   3. 手机端看不见 `.obsidian`，出了问题没法自救。
 *
 * 容器里再按用途分：
 *   storage/  账本 JSONL 与索引（插件私有数据）
 *   backup/   账本备份 zip（用户可单独拷走）
 *
 * 与 bz Reader 的 `bz-reader/storage`、bz Review 的 `bz-review/storage`
 * 同形制；目录名不带空格，避免同步工具与命令行反复翻车。
 */

/** 库根的数据容器 */
export const DATA_ROOT = 'bz-bill'

/** 账本 JSONL 与索引 */
export const STORE_DIR = `${DATA_ROOT}/storage`

/** 账本备份 zip */
export const BACKUP_DIR = `${DATA_ROOT}/backup`

/** 旧版账本目录：0.0.1 之前写在插件目录里 */
export const LEGACY_STORE_DIR = '.obsidian/plugins/bz-bill/store'

/** 一次性布局迁移的完成标记；旧目录被同步工具复活时靠它兜底 */
export const LAYOUT_MARKER = `${DATA_ROOT}/.layout-v1`
