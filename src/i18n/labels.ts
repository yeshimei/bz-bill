/**
 * 内置数据的展示名。
 *
 * 分类名与账户名是**数据**：`Entry` 只存 `cat_food` / `acct_wechat_wallet`
 * 这样的稳定 id，名字按当前界面语言现取。这样切语言不用改账本，
 * 用户自建的分类、认出来的银行卡名也保持原样。
 *
 * 名字表就是语言包里的 `cat.*` / `acct.*`：中文包是基准，漏一条
 * `tests/i18n-packs.test.ts` 直接红。
 */
import { BUILTIN_ACCOUNT_IDS } from '../core/account/resolve'
import { BUILTIN_CATEGORIES } from '../core/classify/builtin-categories'

import { t, type MsgKey } from './strings'
import { ZH } from './zh'

const CATEGORY_IDS = new Set(BUILTIN_CATEGORIES.map((category) => category.id))
const ACCOUNT_IDS = new Set<string>(BUILTIN_ACCOUNT_IDS)

function labelOf(prefix: string, id: string): string | null {
  const key = `${prefix}${id}`
  return key in ZH ? t(key as MsgKey) : null
}

/** 内置分类的当前语言名字；不是内置分类时返回 null */
export function builtinCategoryName(id: string): string | null {
  if (!CATEGORY_IDS.has(id)) return null
  return labelOf('cat.', id.replace(/^cat_/, ''))
}

/** 内置账户的当前语言名字；不是内置账户时返回 null */
export function builtinAccountName(id: string): string | null {
  if (!ACCOUNT_IDS.has(id)) return null
  return labelOf('acct.', id.replace(/^acct_/, ''))
}

/** 分类的展示名：内置分类跟语言，自定义分类用用户自己起的名字 */
export function categoryDisplayName(category: { id: string; name: string }): string {
  return builtinCategoryName(category.id) ?? category.name
}

/** 账户的展示名：内置账户跟语言，其余（各银行、用户自建）用原名 */
export function accountDisplayName(account: { id: string; name: string }): string {
  return builtinAccountName(account.id) ?? account.name
}

/**
 * 账户展示名解析：给定账户记录列表与条目上的 fromAccountId，返回界面可读名。
 *
 * 记录缺失时：内置账户按当前语言取名字；其余退回「未识别」，
 * 绝不把 `acct_xxx` 这类内部 ID 亮给用户。
 */
export function accountLabelOf(
  accounts: readonly { id: string; name: string }[],
  accountId: string,
): string {
  const record = accounts.find((account) => account.id === accountId)
  if (record !== undefined) return accountDisplayName(record)

  // 旧账本里遗留过不带前缀的 `external`，与 `acct_external` 同指未识别
  const normalized = accountId === 'external' ? 'acct_external' : accountId
  return builtinAccountName(normalized) ?? t('settings.account.kind.external')
}
