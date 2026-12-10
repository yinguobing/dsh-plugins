#!/usr/bin/env node
/**
 * 线上校验：像 DSH 那样去拉索引，然后按 DSH 的规则挑它的毛病。
 *
 *   node tools/verify-live.mjs                    默认读 package.json 的 indexUrl
 *   node tools/verify-live.mjs https://.../index.json
 *
 * 这里刻意复刻客户端的三条硬要求，缺一条用户端就是「读不到」：
 *   1. `redirect: "error"` —— DSH 用的是 redirect: error，任何 3xx 都算失败，
 *      不会替你跟随。nginx 里一条 try_files 落到 @to_blog 就是 301，索引直接废。
 *   2. `accept: application/json` —— 服务端要真的给 JSON，而不是 HTML 错误页。
 *   3. 图标按索引 URL 解析 —— 相对路径 "icons/x.svg" 拼出来必须能 200 拿到，
 *      且不超过 256 KiB（格式规范的上限）。
 *
 * 校验器本身用 DSH 官方那个包，不自己抄规则。
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
const URL_ = process.argv[2] ?? pkg.indexUrl
const ICON_LIMIT = 256 * 1024

const problems = []
const fail = message => {
  problems.push(message)
  console.error(`  ✗ ${message}`)
}

console.log(`索引地址 ${URL_}`)

let response
try {
  response = await fetch(URL_, {
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
} catch (error) {
  console.error(`✗ 拉不到：${error.message}`)
  console.error('  3xx 会以 "redirect mode is error" 的形式抛在这里 —— 先看 nginx 有没有把它 301 走。')
  process.exit(1)
}

if (!response.ok) {
  console.error(`✗ HTTP ${response.status}（要求 2xx）`)
  process.exit(1)
}
const type = response.headers.get('content-type') ?? ''
if (!type.includes('json')) fail(`content-type 是 "${type}"，不是 json`)
if (response.redirected) fail('发生了重定向（DSH 不跟随）')

const body = await response.text()
console.log(`  ✓ HTTP ${response.status} · ${type} · ${(body.length / 1024).toFixed(1)} KB`)

let index
try {
  index = parseMarketIndex(JSON.parse(body), URL_)
} catch (error) {
  console.error(`✗ 索引不合规：${error.name}: ${error.message}`)
  if (error.path !== undefined) console.error(`  出错位置：${error.path}`)
  process.exit(1)
}
console.log(`  ✓ 官方校验器通过：${index.plugins.length} 个插件`)

for (const plugin of index.plugins) {
  console.log(`\n${plugin.name}  ${plugin.versions[0]?.version ?? '?'}`)
  if (plugin.icon === undefined) continue
  const iconUrl = new URL(plugin.icon, URL_).href
  try {
    const icon = await fetch(iconUrl, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    if (!icon.ok) {
      fail(`${plugin.name}: 图标 HTTP ${icon.status} ${iconUrl}`)
      continue
    }
    const bytes = (await icon.arrayBuffer()).byteLength
    if (bytes > ICON_LIMIT) fail(`${plugin.name}: 图标 ${bytes} 字节，超过 ${ICON_LIMIT}`)
    else console.log(`  ✓ 图标 ${iconUrl.replace(/^https:\/\/[^/]+/, '')} ${bytes} 字节`)
  } catch (error) {
    fail(`${plugin.name}: 图标取不到 ${iconUrl}（${error.message}）`)
  }
}

if (problems.length > 0) {
  console.error(`\n✗ ${problems.length} 个问题`)
  process.exit(1)
}
console.log('\n✓ 线上索引可用')
