#!/usr/bin/env node
/**
 * 索引验收：用 **DSH 官方的校验器**（@deepseek-ai/dsh-plugin-market-index，npm 上有）
 * 解析产物，再逐个确认列出的版本真的能从 registry 装出来。
 *
 * 自己照文档抄一遍规则没有意义——照抄会抄漏，而漏掉的那条就是用户端整份索引被拒。
 *
 *   node tools/validate.mjs            本地
 *   INDEX_URL=... node tools/validate.mjs   CI（图标要按最终的绝对地址解析）
 */
import { readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
const INDEX_URL = process.env.INDEX_URL ?? pkg.indexUrl
const raw = await readFile(join(ROOT, 'site', 'index.json'), 'utf8')

let index
try {
  index = parseMarketIndex(JSON.parse(raw), INDEX_URL)
} catch (error) {
  console.error(`✗ 索引不合规：${error.name}: ${error.message}`)
  if (error.path !== undefined) console.error(`  出错位置：${error.path}`)
  process.exit(1)
}
console.log(`✓ 格式校验通过（${(raw.length / 1024).toFixed(1)} KB，索引地址 ${INDEX_URL}）`)

const problems = []
for (const plugin of index.plugins) {
  console.log(`\n${plugin.name}`)
  if (plugin.icon !== undefined) {
    console.log(`  图标 ${plugin.icon}`)
    // 图标一律拷在 site/icons/ 里，所以按文件名核对本地那份——
    // 不因为索引地址换了域名就漏检。
    const local = join(ROOT, 'site', 'icons', plugin.icon.split('/').at(-1))
    if (!existsSync(local)) problems.push(`${plugin.name}: 图标文件不存在 ${local}`)
    else {
      const info = await stat(local)
      if (info.size === 0 || info.size > 256 * 1024) problems.push(`${plugin.name}: 图标大小异常 ${info.size}`)
    }
  }
  for (const version of plugin.versions) {
    const target = marketInstallTarget(plugin.name, version)
    if (version.source.type !== 'npm') {
      console.log(`  ${version.version}  git 源，跳过存在性检查（钉的是 ${version.source.commit.slice(0, 8)}）`)
      continue
    }
    try {
      const found = execFileSync('npm', ['view', `${target.spec}`, 'version'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
      }).trim()
      console.log(`  ${version.version}  ✓ registry 上存在（${found}）`)
    } catch (error) {
      problems.push(`${plugin.name}@${version.version}: registry 上没有这个版本（${target.spec}）`)
      console.log(`  ${version.version}  ✗ 装不出来`)
    }
  }
}

if (problems.length > 0) {
  console.error(`\n✗ ${problems.length} 个问题：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log('\n✓ 全部通过')
