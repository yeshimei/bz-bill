import { describe, expect, it } from 'vitest'

import { avatarColor, brandIconFor, initialOf } from '../src/ui/avatar'

describe('initialOf', () => {
  it('中文取第一个字', () => {
    expect(initialOf('瑞幸咖啡')).toBe('瑞')
  })

  it('英文转大写', () => {
    expect(initialOf('pdd')).toBe('P')
  })

  it('前后空白不影响取字', () => {
    expect(initialOf('  王紫榴 ')).toBe('王')
  })

  it('空名字给占位点，不能是空字符串', () => {
    expect(initialOf('')).toBe('·')
    expect(initialOf('   ')).toBe('·')
  })
})

describe('avatarColor', () => {
  it('同一个名字每次都是同一个颜色', () => {
    expect(avatarColor('拼多多')).toBe(avatarColor('拼多多'))
  })

  it('返回合法十六进制色', () => {
    expect(avatarColor('拼多多')).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('空名字也能给色，不抛错', () => {
    expect(avatarColor('')).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('不同名字不要都挤到同一个色上', () => {
    const names = ['拼多多', '瑞幸咖啡', '王紫榴', '清岗涧卫生室', '链动小铺', '候妮']
    const colors = new Set(names.map((name) => avatarColor(name)))
    expect(colors.size).toBeGreaterThan(1)
  })
})

describe('brandIconFor', () => {
  it.each([
    ['微信红包', 'wechat'],
    ['微信支付', 'wechat'],
    ['零钱', 'wechat'],
    ['支付宝', 'alipay'],
    ['花呗', 'alipay'],
    ['美团外卖', 'meituan'],
    ['淘宝', 'taobao'],
    ['微博', 'weibo'],
    ['京东商城', 'jd'],
    ['滴滴出行', 'didi'],
    ['瑞幸咖啡', 'luckin'],
    ['饿了么外卖', 'eleme'],
    ['中国移动', 'chinamobile'],
    ['工商银行', 'icbc'],
    ['拼多多', 'pinduoduo'],
    ['闲鱼', 'xianyu'],
    ['得物', 'dewu'],
    ['盒马鲜生', 'hema'],
    ['海底捞', 'haidilao'],
    ['高德地图', 'amap'],
    ['去哪儿', 'qunar'],
    ['飞猪旅行', 'fliggy'],
    ['12306', 'railway12306'],
    ['贝壳找房', 'beike'],
    ['链家地产', 'lianjia'],
    ['58同城', '58'],
    ['BOSS直聘', 'boss'],
    ['腾讯视频', 'tencentvideo'],
    ['爱奇艺', 'iqiyi'],
    ['优酷', 'youku'],
    ['芒果TV', 'mango'],
    ['网易云音乐', 'neteasecloudmusic'],
    ['QQ音乐', 'qqmusic'],
    ['酷狗音乐', 'kugou'],
    ['喜马拉雅', 'ximalaya'],
    ['中国联通', 'chinaunicom'],
    ['中国电信', 'chinatelecom'],
    ['建设银行', 'ccb'],
    ['农业银行', 'abc'],
    ['中国银行', 'bankofchina'],
    ['交通银行', 'bocom'],
    ['招商银行', 'cmb'],
    ['邮储银行', 'psbc'],
    ['中信银行', 'citic'],
    ['浦发银行', 'spdb'],
    ['民生银行', 'minsheng'],
    ['兴业银行', 'cib'],
    ['光大银行', 'ceb'],
    ['平安银行', 'pingan'],
    ['抖音', 'douyin'],
    ['快手', 'kuaishou'],
  ])('常见渠道「%s」命中内置品牌图标', (merchant, key) => {
    const brand = brandIconFor(merchant)
    expect(brand).not.toBeNull()
    expect(brand?.key).toBe(key)
    expect(typeof brand?.color).toBe('string')
    expect(typeof brand?.ink).toBe('string')
  })

  it('别名按包含命中：「支付宝-某某商户」归到支付宝', () => {
    expect(brandIconFor('支付宝-链动小铺')?.key).toBe('alipay')
  })

  it('最长别名优先，通用短词不抢命中', () => {
    // 不被美团的「外卖」抢走
    expect(brandIconFor('饿了么外卖')?.key).toBe('eleme')
    // 不被 Apple Music 的通用词抢走
    expect(brandIconFor('网易云音乐')?.key).toBe('neteasecloudmusic')
    // 单字符别名已剔除，带字母 x 的普通商户不误伤
    expect(brandIconFor('Max 便利店')).toBeNull()
  })

  it('内置矢量 / 位图至少有一种载体', () => {
    const douyin = brandIconFor('抖音')
    expect(douyin?.img).toBeTruthy()
    const alipay = brandIconFor('支付宝')
    expect(alipay?.svg).toBeTruthy()
  })

  it('认不出的商户回落 null，由调用方走首字色块', () => {
    expect(brandIconFor('清岗涧卫生室')).toBeNull()
    expect(brandIconFor('乔记米线')).toBeNull()
  })

  it('暂无内置图标的品牌回落 null（天猫 / 叮咚买菜）', () => {
    expect(brandIconFor('天猫')).toBeNull()
    expect(brandIconFor('叮咚买菜')).toBeNull()
  })

  it('空名字不命中品牌', () => {
    expect(brandIconFor('')).toBeNull()
    expect(brandIconFor('   ')).toBeNull()
  })
})
