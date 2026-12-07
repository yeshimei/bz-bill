/**
 * 批次 id 路径守卫（P2-28）。
 *
 * raw / pending / dropped 分片都用批次 id 拼文件名；id 混进 `/`、`\`、`..`
 * 或绝对路径前缀，删文件时就可能越出 storage 目录。守卫只放行文件名字符，
 * 脏 id 返回 null，调用方必须跳过、不删任何东西。
 */

import { describe, expect, it } from 'vitest'

import { isSafeBatchId, safeBatchFilePath } from '../src/core/store/batch-id'

describe('批次 id 路径守卫', () => {
  it('合法批次 id 放行', () => {
    expect(isSafeBatchId('batch_alipay_ab12cd34_20260315020000')).toBe(true)
    expect(isSafeBatchId('batch_wechat_ef56gh78_20260315020000-2')).toBe(true)
  })

  it('路径穿越 / 绝对路径 / 分隔符 / 非法字符一律拒绝', () => {
    const bad = [
      '',
      '.',
      '..',
      '../outside',
      '../../etc/passwd',
      '/abs/path',
      'a/b',
      'a\\b',
      'a b',
      'a:b',
      'a.b',
      'foo\0bar',
    ]
    for (const id of bad) {
      expect(isSafeBatchId(id), `id=${JSON.stringify(id)}`).toBe(false)
    }
  })

  it('拼出的路径必须留在目录内；脏 id 返回 null，调用方不删任何东西', () => {
    const dir = 'bz-bill/storage/raw'
    expect(safeBatchFilePath(dir, 'batch_alipay_ab12cd34_20260315020000', '.jsonl')).toBe(
      `${dir}/batch_alipay_ab12cd34_20260315020000.jsonl`,
    )
    for (const id of ['../outside', '../../etc/passwd', '/abs/path', 'a/b', '..', 'a\\b']) {
      expect(safeBatchFilePath(dir, id, '.jsonl'), `id=${JSON.stringify(id)}`).toBeNull()
    }
  })
})
