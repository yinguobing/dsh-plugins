#!/usr/bin/env bash
# ============================================================================
#  把 site/ 推到 dsh.yinguobing.cn
#
#  目标机：阿里云 8.138.38.140（与主站 yinguobing.cn 同一台）
#  落点：  /var/www/dsh/  ← nginx 直接发静态文件，没有后端
#  vhost： /etc/nginx/sites-enabled/yinguobing.cn.dsh.conf
#
#  只用推 .cn 这一台：dsh 子域的 A 记录只指向 .cn，不带 default_server，
#  也不参与主站那套「两台都要部署」的约定（那边是同一份构建喂两个域名，
#  这边只有一台在服务）。
#
#  用法：
#      bash scripts/deploy.sh             # 预览（dry-run，不写任何文件）
#      bash scripts/deploy.sh --apply     # 部署，然后跑一遍线上校验
#      bash scripts/deploy.sh --verify    # 只做线上校验
#
#  依赖：本机 ~/.ssh/openclaw_key 可登录 root@8.138.38.140；node >= 20
# ============================================================================
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
KEY="${DEPLOY_KEY:-$HOME/.ssh/openclaw_key}"
HOST="root@8.138.38.140"
DEST="/var/www/dsh"
SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=20)

MODE="dry"
for a in "$@"; do
  case "$a" in
    --apply) MODE="apply" ;;
    --verify) MODE="verify" ;;
    *) echo "未知参数: $a" >&2; exit 2 ;;
  esac
done

cd "$REPO"

verify() {
  echo
  echo "########## 线上校验 ##########"
  node tools/verify-live.mjs
}

if [ "$MODE" = "verify" ]; then
  verify
  exit 0
fi

# ── 预检 ───────────────────────────────────────────────────────────────
[ -f site/index.json ] || { echo "site/index.json 不存在，先跑 npm run build" >&2; exit 1; }
node -e 'JSON.parse(require("fs").readFileSync("site/index.json","utf8"))' \
  || { echo "site/index.json 不是合法 JSON" >&2; exit 1; }

# 600 的文件会被 rsync -a 原样带到服务器，然后 www-data 读不到、md5 校验也做不下去
# （2026-11-21 在 /tools/paidazi 上踩过）。git 只记可执行位，看不出这个。
BAD=$(find site -type f ! -perm -044 | head -5)
if [ -n "$BAD" ]; then
  echo "这些文件对服务用户不可读，先 chmod 644：" >&2
  echo "$BAD" >&2
  exit 1
fi

F=(-ai --delete)
[ "$MODE" = "dry" ] && F+=(-n)
echo "########## ${HOST}:${DEST}  $([ "$MODE" = dry ] && echo '【预览，不写入】' || echo '【部署】') ##########"

ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ${DEST}" 
rsync "${F[@]}" -e "ssh ${SSH_OPTS[*]}" site/ "${HOST}:${DEST}/"

[ "$MODE" = "dry" ] && { echo; echo "预览结束。加 --apply 才真的写。"; exit 0; }

ssh "${SSH_OPTS[@]}" "$HOST" \
  "chown -R www-data:www-data ${DEST} && find ${DEST} -type f -exec chmod 644 {} \; && find ${DEST} -type d -exec chmod 755 {} \;"

verify
