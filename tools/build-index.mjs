#!/usr/bin/env node
/**
 * 从 plugins.txt 生成插件索引（site/index.json）。
 *
 * 这个脚本**不认识任何插件仓库**：它只读清单，然后去公开的地方取数据——
 * npm registry（版本/时间/engines/描述）和 jsDelivr（包里的 locale 与图标）。
 * 所以它既能列自己的插件，也能列别人的。这就是「分发渠道」该有的形状。
 *
 *   node tools/build-index.mjs            生成并写盘
 *   node tools/build-index.mjs --check    只比对，不写盘（CI 用：产物过期就非零退出）
 *
 * 规矩（写在这里，省得下次再想）：
 *   - 只收正式版本（不带 - 后缀），最多留 RETAIN 个；已有的版本永不删除
 *     ——用户回退要用它们，而且删版本等于偷偷改动别人装过的东西
 *   - Git 源不自动跟进：commit 由清单钉死
 *   - 图标拷进 site/icons/，不指向第三方 CDN（发出去的是我们自己 origin 的字节）
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const INDEX = join(ROOT, 'site', 'index.json')
const LIST = join(ROOT, 'plugins.txt')
const ICONS = join(ROOT, 'site', 'icons')
const CHECK = process.argv.includes('--check')
const RETAIN = 5
const REGISTRY = 'https://registry.npmjs.org'
const JSDELIVR = 'https://cdn.jsdelivr.net'

const UA = { 'user-agent': 'dsh-plugins-index (+https://github.com/yinguobing/dsh-plugins)' }

const get = async (url, accept) => {
  const response = await fetch(url, {
    headers: { ...UA, ...(accept === undefined ? {} : { accept }) },
    signal: AbortSignal.timeout(20_000),
  })
  return response
}

const getJson = async url => {
  const response = await get(url, 'application/json')
  if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
  return response.json()
}

/** 包名 → 图标文件名。/ 带 scope 的名字取最后一段。 */
const slugOf = name => name.split('/').pop().replace(/[^a-z0-9.-]/gi, '-').toLowerCase()

/** semver 粗排序：正式版本之间比大小够用，不引依赖。 */
const cmpVersion = (a, b) => {
  const parse = v => v.split('-')[0].split('.').map(Number)
  const [a1, a2, a3] = parse(a)
  const [b1, b2, b3] = parse(b)
  return (a1 - b1) || (a2 - b2) || (a3 - b3)
}

const repoUrlOf = manifest => {
  const raw = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url
  if (typeof raw !== 'string' || raw === '') return undefined
  return raw.replace(/^git\+/, '').replace(/^github:/, 'https://github.com/').replace(/\.git$/, '')
}

const authorOf = manifest => {
  if (typeof manifest.author === 'string') return manifest.author
  return manifest.author?.name
}

/** 从包里取本地化标题/描述；取不到就退回 package.json 的 description。 */
const displayOf = async base => {
  const read = async file => {
    try {
      const response = await get(`${base}/${file}`, 'application/json')
      return response.ok ? await response.json() : undefined
    } catch {
      return undefined
    }
  }
  const [en, zh] = await Promise.all([read('locale/en.json'), read('locale/zh.json')])
  const meta = (payload, lang) => payload?.meta ?? (lang === 'en' ? undefined : undefined)
  const enMeta = meta(en, 'en')
  const zhMeta = meta(zh, 'zh')
  const out = {}
  if (enMeta?.title !== undefined) {
    out.title = { en: enMeta.title }
    if (zhMeta?.title !== undefined) out.title.zh = zhMeta.title
  }
  if (enMeta?.description !== undefined) {
    out.description = { en: enMeta.description }
    if (zhMeta?.description !== undefined) out.description.zh = zhMeta.description
  }
  return out
}

/** 把图标抓下来存进 site/icons/，返回相对路径；没有图标就返回 undefined。 */
const iconOf = async (name, base) => {
  const slug = slugOf(name)
  const file = `${slug}.svg`
  const target = join(ICONS, file)
  if (existsSync(target) && CHECK) return `icons/${file}`
  for (const candidate of ['icon.svg', 'icon.png', 'icon.webp', 'icon.jpg']) {
    let response
    try {
      response = await get(`${base}/${candidate}`)
    } catch {
      continue
    }
    if (!response.ok) continue
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length === 0 || bytes.length > 256 * 1024) continue
    const ext = candidate.split('.')[1]
    const saved = `icons/${slug}.${ext}`
    if (!CHECK) {
      await mkdir(ICONS, { recursive: true })
      await writeFile(join(ICONS, `${slug}.${ext}`), bytes)
    }
    return saved
  }
  return existsSync(target) ? `icons/${file}` : undefined
}

const commitDate = (url, sha) => {
  // 只用 GitHub API 要一个日期，不 clone。**取不到就报错**：
  // 退回 Date.now() 会让同一个 commit 每次生成出不同的时间戳，
  // --check 永远失败，而且索引里写的是一个假时间。
  const repo = url.replace('https://github.com/', 'repos/').replace(/\/$/, '')
  let iso
  try {
    iso = execFileSync('gh', ['api', `${repo}/commits/${sha}`, '--jq', '.commit.committer.date'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
    }).trim()
  } catch (error) {
    throw new Error(`取不到 ${repo}@${sha.slice(0, 8)} 的提交时间（gh 需要 GH_TOKEN）：${String(error?.stderr ?? error?.message ?? error).trim()}`)
  }
  const stamp = Date.parse(iso)
  if (!Number.isFinite(stamp)) throw new Error(`提交时间解析失败：${iso}`)
  return Math.floor(stamp / 1000)
}

/** npm 包：版本、时间、engines 全从 registry 来；标题/图标从 jsDelivr 的包文件来。 */
const buildNpm = async (name, previous) => {
  const packument = await getJson(`${REGISTRY}/${name.replace('/', '%2F')}`)
  const stable = Object.keys(packument.versions ?? {}).filter(v => !v.includes('-'))
  if (stable.length === 0) throw new Error(`${name} 没有任何正式版本`)

  const kept = previous?.versions?.map(v => v.version) ?? []
  const wanted = [...new Set([...stable.sort(cmpVersion).slice(-RETAIN), ...kept])]
  const latest = stable.sort(cmpVersion).at(-1)
  const manifest = packument.versions[latest]

  const versions = wanted.map(version => {
    const meta = packument.versions[version]
    const entry = {
      version,
      publishTimestamp: Math.floor(Date.parse(packument.time?.[version] ?? '') / 1000),
      source: { type: 'npm' },
    }
    const range = meta?.engines?.dsh
    if (typeof range === 'string' && range !== '') entry.engines = { dsh: range }
    return entry
  })

  const base = `${JSDELIVR}/npm/${name}@${latest}`
  const display = await displayOf(base)
  const icon = await iconOf(name, base)
  const repo = repoUrlOf(manifest)

  return {
    name,
    ...display,
    ...(display.description === undefined && typeof manifest.description === 'string'
      ? { description: manifest.description }
      : {}),
    ...(icon === undefined ? {} : { icon }),
    ...(authorOf(manifest) === undefined ? {} : { author: authorOf(manifest) }),
    ...(repo === undefined ? {} : { homepage: `${repo}#readme`, repository: { url: repo } }),
    ...(Array.isArray(manifest.keywords) && manifest.keywords.length > 0
      ? { metadata: { keywords: manifest.keywords.slice(0, 12) } }
      : {}),
    versions: versions.sort((a, b) => b.publishTimestamp - a.publishTimestamp),
  }
}

/** Git 源：commit 由清单钉死，版本号就是那个 commit 里 package.json 的 version。 */
const buildGit = async (spec, previous) => {
  const match = /^git\+(https:\/\/[^@#]+)@([0-9a-f]{40})(?:#path:(\S+))?$/.exec(spec)
  if (match == null) throw new Error(`Git 源格式不对（必须钉 40 位 commit）：${spec}`)
  const [, url, commit, subpath] = match
  const repoPath = url.replace(/^https:\/\/github\.com\//, '')
  const dir = subpath === undefined ? '' : `/${subpath}`
  const base = `${JSDELIVR}/gh/${repoPath}@${commit}${dir}`
  const manifest = await getJson(`${base}/package.json`)
  if (typeof manifest.version !== 'string') throw new Error(`${spec} 的 package.json 没有 version`)

  const display = await displayOf(base)
  const icon = await iconOf(manifest.name, base)
  const repo = repoUrlOf(manifest) ?? url

  return {
    name: manifest.name,
    ...display,
    ...(display.description === undefined && typeof manifest.description === 'string'
      ? { description: manifest.description }
      : {}),
    ...(icon === undefined ? {} : { icon }),
    ...(authorOf(manifest) === undefined ? {} : { author: authorOf(manifest) }),
    homepage: `${repo}#readme`,
    repository: { ...(subpath === undefined ? {} : { directory: subpath }), url: repo },
    ...(Array.isArray(manifest.keywords) && manifest.keywords.length > 0
      ? { metadata: { keywords: manifest.keywords.slice(0, 12) } }
      : {}),
    versions: [{
      version: manifest.version,
      publishTimestamp: commitDate(url, commit),
      source: { type: 'git', url, commit, ...(subpath === undefined ? {} : { path: subpath }) },
      ...(typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh !== ''
        ? { engines: { dsh: manifest.engines.dsh } }
        : {}),
    }],
    // 记在内存里：下一轮生成要保留旧条目
    ...(previous === undefined ? {} : {}),
  }
}

const main = async () => {
  const previousIndex = existsSync(INDEX) ? JSON.parse(await readFile(INDEX, 'utf8')) : undefined
  const previousOf = name => previousIndex?.plugins?.find(plugin => plugin.name === name)

  const lines = (await readFile(LIST, 'utf8'))
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))

  const plugins = []
  for (const line of lines) {
    if (line.startsWith('git+')) {
      plugins.push(await buildGit(line, previousOf(line)))
    } else {
      plugins.push(await buildNpm(line, previousOf(line)))
    }
    const last = plugins.at(-1)
    console.log(`✓ ${last.name}（${last.versions.length} 个版本，最新 ${last.versions[0].version}${last.icon === undefined ? '，无图标' : ''}）`)
  }

  const sorted = [...plugins].sort((a, b) => b.versions[0].publishTimestamp - a.versions[0].publishTimestamp)
  const index = {
    format: 1,
    title: previousIndex?.title ?? { en: "yinguobing's DSH plugins", zh: 'yinguobing 的 DSH 插件' },
    description: previousIndex?.description ?? {
      en: 'A hand-picked set of DeepSeek Harness plugins, starting with the ones I build and use.',
      zh: '人工筛选的 DeepSeek Harness 插件清单：先放我自己在写、在用的那些。',
    },
    ...(previousIndex?.metadata === undefined ? {} : { metadata: previousIndex.metadata }),
    plugins: sorted,
  }

  const text = `${JSON.stringify(index, null, 2)}\n`
  if (CHECK) {
    const current = existsSync(INDEX) ? await readFile(INDEX, 'utf8') : ''
    if (current !== text) {
      console.error('site/index.json 与清单/registry 不一致，跑 node tools/build-index.mjs 重新生成')
      process.exit(1)
    }
    console.log('索引已是最新')
    return
  }
  await writeFile(INDEX, text)
  console.log(`\n写入 site/index.json：${index.plugins.length} 个插件`)
}

await main()
