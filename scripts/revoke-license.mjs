#!/usr/bin/env node
/**
 * 维护停用名单 `docs/revoked.json`。
 *
 *   node scripts/revoke-license.mjs --add BZB-2026-0001
 *   node scripts/revoke-license.mjs --id BZR-AF-2026-0017      # 赞助人码，和 Reader/Review 同步封
 *   node scripts/revoke-license.mjs --id BZR-AF-2026-0017 --id BZR-AF-2026-0018
 *   node scripts/revoke-license.mjs --remove BZB-2026-0001
 *   node scripts/revoke-license.mjs --unrevoke BZR-AF-2026-0017
 *   node scripts/revoke-license.mjs --list
 *
 * 每次都重签整份名单：签名覆盖「版本 + 排序后的码号 + 摘要」的固定拼接串，
 * 不签 JSON 原文（换行与键序都会漂）。改完直接提交 docs/revoked.json 即可，
 * 插件启动时会从 GitHub / 码云各拉一次。
 *
 * 赞助人码（BZR-*）一枚能在 Reader / Review / Bill 三个插件激活，封它必须
 * 三边名单都到；本仓脚本会先查 Reader 台账，确认码号真实存在且只签过一次。
 * 日常用 bz 主仓的 `scripts/revoke-sponsor-all.mjs --id BZR-... --push`
 * 一次改三边，不要只封本仓这一半。
 *
 * 注意：改完名单**必须**提交并推送，否则线上用户拉到的还是旧名单。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createSign } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const privatePath = join(here, 'keys', 'private.pem')
const docPath = join(here, '..', 'docs', 'revoked.json')
// 赞助人码三边名单一起封：Reader 的台账与名单在兄弟仓，按仓库相对位置找，
// 不写死本机绝对路径，换机器 checkout 到同一父目录即可用。
const readerLedgerPath = join(here, '..', '..', 'bz-reader', 'scripts', 'keys', 'issued', 'ledger.json')
const readerRevokedPath = join(here, '..', '..', 'bz-reader', 'docs', 'revoked.json')

const args = process.argv.slice(2)
const fail = (message) => {
  console.error(message)
  process.exit(1)
}

/** 一个参数可以写多次：--id A --id B；--id 与 --add 同义 */
function collectValues(...names) {
  const out = []
  for (let i = 0; i < args.length; i += 1) {
    if (!names.includes(args[i])) continue
    const v = (args[i + 1] ?? '').trim()
    if (v !== '' && !v.startsWith('--')) out.push(v.toUpperCase())
  }
  return out
}

const list = args.includes('--list')
const targets = collectValues('--add', '--id')
const removed = collectValues('--remove', '--unrevoke')
const hashAt = args.indexOf('--hash')
const hashValue = hashAt >= 0 ? (args[hashAt + 1] ?? '').trim().toLowerCase() : ''

if (!existsSync(privatePath)) fail(`找不到私钥：${privatePath}\n先跑 node scripts/gen-keys.mjs`)

const current = existsSync(docPath)
  ? JSON.parse(readFileSync(docPath, 'utf8'))
  : { v: 1, updatedAt: 0, ids: [], hashes: [], sig: '' }

const ids = new Set((current.ids ?? []).map((x) => String(x).trim().toUpperCase()))
const hashes = new Set((current.hashes ?? []).map((x) => String(x).trim().toLowerCase()))

if (list) {
  console.log('版本：', current.updatedAt)
  console.log('码号：', ids.size === 0 ? '（无）' : '')
  for (const id of [...ids].sort()) console.log('  ', id)
  console.log('摘要：', hashes.size === 0 ? '（无）' : '')
  for (const h of [...hashes].sort()) console.log('  ', h)
  process.exit(0)
}

if (targets.length === 0 && removed.length === 0 && hashValue === '') {
  fail('用法：--id BZB-2026-0001 | --id BZR-AF-2026-0017 | --unrevoke ... | --hash <摘要> | --list')
}

const BZB_RE = /^BZB-\d{4}-\d{4}$/
const BZR_RE = /^BZR-[A-Z0-9][A-Z0-9-]{2,39}$/

/** Reader 台账：赞助人码记在那边；读不到就跳过校验并提醒 */
function readerLedgerCounts() {
  if (!existsSync(readerLedgerPath)) return null
  try {
    const doc = JSON.parse(readFileSync(readerLedgerPath, 'utf8'))
    const out = new Map()
    for (const batch of doc.batches ?? []) {
      for (const c of batch.codes ?? []) {
        if (typeof c.id !== 'string') continue
        const id = c.id.trim().toUpperCase()
        out.set(id, (out.get(id) ?? 0) + 1)
      }
    }
    return out
  } catch {
    return null
  }
}

const ledger = readerLedgerCounts()
/** Reader 线上已签发的停用名单：码号在里面就是真码，台账漏记不算错 */
const readerRevoked = (() => {
  if (!existsSync(readerRevokedPath)) return new Set()
  try {
    const doc = JSON.parse(readFileSync(readerRevokedPath, 'utf8'))
    return new Set((doc.ids ?? []).map((x) => String(x).trim().toUpperCase()))
  } catch {
    return new Set()
  }
})()
for (const target of targets) {
  if (target.startsWith('BZB-')) {
    if (!BZB_RE.test(target)) fail(`BZB 码号形态不对：${target}`)
  } else if (target.startsWith('BZR-')) {
    if (!BZR_RE.test(target)) fail(`BZR 码号形态不对：${target}`)
    if (ledger) {
      const n = ledger.get(target) ?? 0
      if (n === 0) {
        if (readerRevoked.has(target)) {
          console.log(`  （${target} 不在 Reader 台账，但已在 Reader 线上停用名单里，按历史码放行）`)
        } else {
          fail(`Reader 台账里没有 ${target} —— 赞助人码记在 bz-reader，确认是不是打错了`)
        }
      }
      if (n > 1) fail(`${target} 在 Reader 台账里出现 ${n} 次（同一码号签过多枚码），封一个会一起封掉，先查清`)
    } else {
      console.error(`! 读不到 Reader 台账（${readerLedgerPath}），跳过「码号是否存在」校验`)
    }
  } else {
    fail(`只支持 BZB- / BZR- 码号：${target}`)
  }
  ids.add(target)
}

for (const id of removed) {
  if (!ids.has(id)) fail(`名单里没有 ${id}`)
  ids.delete(id)
}

if (hashValue !== '') {
  if (!/^[0-9a-f]{16,64}$/.test(hashValue)) fail(`摘要形态不对：${hashValue}`)
  hashes.add(hashValue)
}

const updatedAt = Date.now()
const doc = {
  v: 1,
  updatedAt,
  ids: [...ids].sort(),
  hashes: [...hashes].sort(),
}

/** 与插件端 `revokedSignText` 逐字一致：五段固定拼接串 */
const signText = [
  'bzr-revoked',
  String(doc.v),
  String(updatedAt),
  doc.ids.map((x) => x.toUpperCase()).sort().join(','),
  doc.hashes.map((x) => x.toLowerCase()).sort().join(','),
].join('\n')

const signer = createSign('sha256')
signer.update(Buffer.from(signText, 'utf8'))
const der = signer.sign({ key: readFileSync(privatePath, 'utf8'), dsaEncoding: 'der' })

function derToP1363(sig) {
  let at = 2
  const readInt = () => {
    const len = sig[at + 1] ?? 0
    const val = sig.subarray(at + 2, at + 2 + len)
    at += 2 + len
    const out = Buffer.alloc(32)
    let start = 0
    while (start < val.length && val[start] === 0) start += 1
    val.copy(out, 32 - (val.length - start), start)
    return out
  }
  return Buffer.concat([readInt(), readInt()])
}

doc.sig = Buffer.from(derToP1363(der)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

mkdirSync(join(here, '..', 'docs'), { recursive: true })
writeFileSync(docPath, `${JSON.stringify(doc, null, 2)}\n`)
console.log(`已写入 ${docPath}`)
console.log(`码号 ${doc.ids.length} 个，摘要 ${doc.hashes.length} 个，版本 ${updatedAt}`)
console.log('记得提交并推送，否则用户拉到的还是旧名单')
