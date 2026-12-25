#!/usr/bin/env bash
# 生成待审转载卡专用 IconMCP 图标（https://iconmcp.com，UI8 MIT 许可）：
# 优先复用本机 lark-design 已拉取的官方 IconMCP SVG（16×16，stroke 1.25），
# 缺失时直接从 https://iconmcp.com/mcp 拉取；按飞书卡片槽位配色渲染为 48×48 PNG，
# 输出到 api/cardicons/imcp-*.png，由 api/feishu_review_card_icons.go 打包并在发卡时按应用上传缓存。
#
# 飞书 Card JSON 2.0 的 custom_icon 只认上传所得 img_key，不能直接用 SVG 也不会自动着色。
# 用法：tools/gen-reprint-card-icons.sh   依赖 rsvg-convert（brew install librsvg）、node（仅缺本地 SVG 时）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/api/cardicons"
LOCAL_ICONMCP_DIR="${ICONMCP_SVG_DIR:-$ROOT/../lark-design/scripts/icons/svg}"
SRC="$(mktemp -d)"
trap 'rm -rf "$SRC"' EXIT

color_of() {
  case "$1" in
    blue)     echo "#3370FF" ;; # 卡片头部：飞书主蓝，与主操作同色系（白底 4.28:1、深底 3.45:1）
    green)    echo "#1F9D55" ;; # 已完成 / 已发布状态（白底 3.57:1、浅灰 3.30:1、深底 4.15:1）
    default)  echo "#80868F" ;; # 普通描边按钮：双端对比度均超 3:1 的中性灰（白底 3.67:1、深色按钮底 #2e3035 3.60:1）
    muted)    echo "#828891" ;; # 辅助元信息 / 待核条目 / 折叠箭头：全底色均超 3.2:1 的中性灰（白/浅灰/浅橙/浅红及深色底）
    inverse)  echo "#FFFFFF" ;; # 实心主按钮 / 危险实心按钮：纯白
    danger)   echo "#F54A45" ;; # 危险描边按钮（强制发布）：飞书红（白底 3.53:1、深色按钮底 3.74:1）
    red)      echo "#E54840" ;; # 风险阻断 / 同名重稿警示：高可读红（浅红底 3.55:1、深红底 3.25:1）
    orange)   echo "#D46E00" ;; # 核查提示 / 相似提醒：暖琥珀（浅橙底 3.27:1、深橙底 3.53:1）
    disabled) echo "#BBBFC4" ;; # 禁用按钮（检查未完成）：浅灰
    *) echo "unknown variant $1" >&2; exit 1 ;;
  esac
}

# 输出文件名 = imcp-<IconMCP slug>-<配色>.png，与 api/feishu_review_card_icons.go 常量一致。
ICONS=(
  newspaper:blue
  bolt:blue
  book-open:muted
  eye:default
  eye:inverse
  external-link:default
  external-link:inverse
  circle-check:green
  alert:orange
  alert-circle:red
  alert-circle:orange
  alert-circle:disabled
  info:muted
  edit:orange
  send:inverse
  send:danger
  x-circle:default
  x-circle:red
  chevron-down:muted
)

fetch_iconmcp_svg() {
  local slug="$1" dest="$2"
  node -e '
    const [slug, dest] = process.argv.slice(1);
    const fs = require("node:fs");
    (async () => {
      const res = await fetch("https://iconmcp.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "get_icon", arguments: { name: slug, format: "svg", size: 16, stroke: 1.25 } }
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${slug}`);
      const payload = await res.json();
      const [svgItem, metaItem] = payload?.result?.content ?? [];
      const svgText = svgItem?.text;
      const meta = metaItem?.text ? JSON.parse(metaItem.text) : null;
      if (typeof svgText !== "string" || !svgText.startsWith("<svg ") || meta?.name !== slug) {
        throw new Error(`Invalid IconMCP response for ${slug}`);
      }
      fs.writeFileSync(dest, svgText.trim() + "\n");
    })().catch((err) => { console.error(err); process.exit(1); });
  ' "$slug" "$dest"
}

mkdir -p "$OUT"
for entry in "${ICONS[@]}"; do
  slug="${entry%%:*}"
  variant="${entry##*:}"
  svg="$SRC/$slug.svg"
  if [[ ! -f "$svg" ]]; then
    if [[ -f "$LOCAL_ICONMCP_DIR/$slug.svg" ]]; then
      cp "$LOCAL_ICONMCP_DIR/$slug.svg" "$svg"
    else
      fetch_iconmcp_svg "$slug" "$svg"
    fi
  fi
  colored="$SRC/$slug-$variant.svg"
  sed "s/currentColor/$(color_of "$variant")/g" "$svg" > "$colored"
  rsvg-convert -w 48 -h 48 -o "$OUT/imcp-$slug-$variant.png" "$colored"
  echo "$OUT/imcp-$slug-$variant.png"
done

# 流程进度卡专用同几何圆形图标（16×16，r=6，stroke 1.25，与 circle-check/x-circle/alert-circle 完全对齐）
cat > "$SRC/step-running-blue.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke-width="1.25" stroke-linecap="round">
  <circle cx="8" cy="8" r="6" stroke="#3370FF" stroke-opacity="0.22"/>
  <path d="M8 2 A6 6 0 0 1 13.196 11" stroke="#3370FF"/>
</svg>
EOF
rsvg-convert -w 48 -h 48 -o "$OUT/imcp-step-running-blue.png" "$SRC/step-running-blue.svg"
echo "$OUT/imcp-step-running-blue.png"

cat > "$SRC/step-pending-grey.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#C2C6CC" stroke-width="1.25">
  <circle cx="8" cy="8" r="6"/>
</svg>
EOF
rsvg-convert -w 48 -h 48 -o "$OUT/imcp-step-pending-grey.png" "$SRC/step-pending-grey.svg"
echo "$OUT/imcp-step-pending-grey.png"
