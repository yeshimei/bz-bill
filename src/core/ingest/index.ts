/**
 * 解析器注册表。
 *
 * 全项目**唯一**装配解析器的地方：上层只依赖 `Parser` 接口，
 * 新增平台时改这里就行。
 */

import type { Parser } from '../model/types'

import { AlipayParser } from './alipay'
import { BankParser } from './bank'
import { GenericParser } from './generic'
import { OfxParser } from './ofx'
import { ProfileParser, type CustomSourceProfile } from './profile'
import { WechatParser } from './wechat'

/**
 * 默认解析器集合。数组顺序即嗅探同分时的优先级。
 *
 * 顺序有讲究：平台专属解析器在前，通用解析器垫底。
 * 通用解析器最高只给 0.68，理论上不会抢单，但顺序仍然是最后一道保险。
 *
 * 测试直接用这个函数，不要为了自建来源把它改成读设置——那会把测试
 * 拖进插件配置的依赖里。
 */
export function createDefaultParsers(): Parser[] {
  return [new AlipayParser(), new WechatParser(), new OfxParser(), new BankParser(), new GenericParser()]
}

/**
 * 完整解析器集合：内置四个 + 启用的自建来源。
 *
 * 自建来源排在最后：嗅探上限 0.88 低于平台解析器，同分时内置先取，
 * 顺序是最后一道保险。停用的档案不参与装配。
 */
export function createParsers(profiles: readonly CustomSourceProfile[] = []): Parser[] {
  return [
    ...createDefaultParsers(),
    ...profiles.filter((profile) => profile.enabled).map((profile) => new ProfileParser(profile)),
  ]
}

export { ProfileParser } from './profile'
export type { CanonicalField, CustomSourceProfile } from './profile'
