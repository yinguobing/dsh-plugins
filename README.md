# dsh-plugins

一个**插件索引**：一个 URL，一份人工筛选过的 DSH 插件清单。

DSH 没有第三方商店——「官方目录」随 DSH 一起发，第三方进不去。想分发插件，唯一的办法是自己维护一个索引文件，用户把它加进「发现」页。这个仓库就是干这个的：清单在 [`plugins.txt`](plugins.txt)，索引是它生成的产物。

> **索引地址**：`https://dsh.yinguobing.cn/index.json`（2026-12-10 起在线）
>
> 落地在阿里云 8.138.38.140 的 `/var/www/dsh/`，nginx 直接发静态文件，没有后端。
> 给人看的落地页在 `https://dsh.yinguobing.cn/`。
>
> GitHub Pages 那份是同一份产物的镜像（`https://yinguobing.github.io/dsh-plugins/index.json`），
> 只当预览用 —— 分享出去的地址一律用 `dsh.yinguobing.cn`，国内直连、不走境外。

## 用法（给使用者）

1. DSH → 插件 → 实验性插件 → 打开 **自定义插件索引**
2. 「发现」→ 添加索引源 → 填上面的索引地址
3. 在卡片上点安装，走的是正规的 `pluginManager.installBundle`（带 `engines.dsh` 兼容性检查）

## 提交插件（给作者）

改一行，开 PR：

```
@your-scope/your-plugin
```

或者，如果还没发到 npm，用 Git 源（**必须钉 40 位 commit**）：

```
git+https://github.com/you/your-repo@<40位sha>
# 子目录里的包：
git+https://github.com/you/monorepo@<40位sha>#path:packages/your-plugin
```

CI 会自动做三件事，你不用在本地配环境：

1. 从 npm registry / jsDelivr 取那个包的版本、发布时间、`engines.dsh`、标题描述、图标
2. 用 **DSH 官方的校验器**（`@deepseek-ai/dsh-plugin-market-index`）验收生成的索引
3. 去 registry 确认列出的**每个版本真的存在**

收录标准很简单：**能用、说明清楚、我在自己机器上装过**。不满足就说，改完再来。

## 这个仓库怎么运转

```
plugins.txt              ← 唯一人工维护的文件（也是提交入口）
tools/build-index.mjs    ← 读清单 → 查 registry/jsDelivr → 写 site/index.json
tools/validate.mjs       ← 官方校验器 + registry 存在性（跑本地文件）
tools/verify-live.mjs    ← 拿线上地址当客户端：不许重定向，图标必须 200
scripts/deploy.sh        ← rsync site/ → 8.138.38.140:/var/www/dsh/，然后线上校验
site/index.json          ← 产物，别手改
site/index.html          ← 给人看的落地页（手写，只解释怎么加、收录什么）
site/icons/              ← 图标副本（不指向第三方 CDN）
```

两条 workflow：

- **index.yml** —— 每天 03:17 UTC 跑一次。有变化就**开 PR**，不直接往 main 写：
  索引是别人安装的依据，版本号该由人看一眼再合。改清单或手动触发时直接提交。
- **pages.yml** —— `site/` 有变化就发 Pages（预览镜像）。

用 `GITHUB_TOKEN` 推的 commit 不会触发别的 workflow（GitHub 的规定），所以 index.yml 推完会显式 `gh workflow run pages.yml`。

## 部署（正式地址）

```bash
bash scripts/deploy.sh              # 预览要传什么
bash scripts/deploy.sh --apply      # 推上去，然后跑线上校验
bash scripts/deploy.sh --verify     # 只校验线上
```

只推 `.cn` 那一台。nginx 的 vhost 是 `/etc/nginx/sites-enabled/yinguobing.cn.dsh.conf`，
服务器上的文件**不要手改**——下次 `rsync --delete` 会冲掉，而且它是产物。

`--apply` 之后 `tools/verify-live.mjs` 会真的像 DSH 那样去拉一次：`redirect: "error"`、
要 2xx、要 `application/json`、图标要能 200 拿到。这条链路任一环断了，
用户那边看到的只是「读不到这个索引」，所以校验不通过就别当部署成功。

> 为什么索引页不能落进主站的 `location /`：主站那条 `try_files` 会把未知路径
> 301 到 `/blog/`，而 DSH 不跟随重定向，301 = 整份索引作废。

## 几条自己定的规矩

- **只收录正式版本**（不带 `-` 后缀），最多留最近 5 个；**已列出的版本永不删除**——用户回退要用
- **Git 源不自动跟进**：分支头会移动，自动跟等于悄悄把用户换到另一份代码。commit 由清单钉死
- **图标拷进仓库**：发出去的是我们自己 origin 的字节，不依赖别人的 CDN
- **索引是第三方内容**：DSH 只校验格式，不验证声明。所以收录 = 我读过程序、装过

## 本地跑

```bash
npm ci
npm run build        # 生成 site/index.json
npm run validate     # 官方校验器 + registry 存在性
npm run check        # 产物是否与清单同步（CI 用）
```

## 用在课程里

这个索引也是给学员用的分发口：作业做成 DSH 插件，开一个 PR 就进渠道。
CI 的报错会直接说哪条不合格（没有 `dsh.bundle`、版本没发到 npm、commit 不是 40 位），
比讲一遍规范更有效。
