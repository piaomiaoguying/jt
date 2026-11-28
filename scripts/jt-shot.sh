#!/usr/bin/env bash
# 网页截图统一入口：自动判断锁屏状态并选择截图路径。
#
#   未锁屏 → agent-browser screenshot（复用已启动的浏览器，最快）
#   已锁屏 → 系统 Chrome 直连 captureScreenshot（最快最准，需 Chrome ≥ 152）
#            失败则 → agent-browser Chrome 147 + printToPDF → pdftoppm
#
# 用法：
#   jt-shot.sh <URL 或 file://路径> <输出.png> [选项]
#
# 选项：
#   --viewport WxH     视口尺寸，默认 1920x1080
#   --wait MS          页面加载后等待毫秒数，默认 3000
#   --dpr N            输出像素密度倍数，默认 2
#   --full             整页截图（默认只截视口）
#   --session NAME     agent-browser 会话名，默认 jt
#   --force-pdf        强制走 PDF 路径（用于核对不同路径的一致性）
#   --keep-pdf         保留中间 PDF 文件（默认删除）
#   --chrome PATH      指定系统 Edge/Chrome 可执行文件（也可用 JT_CHROME）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DETECT="$SCRIPT_DIR/detect-lock.sh"
PDFSHOT="$SCRIPT_DIR/cdp-pdf-shot.mjs"
CHROMESHOT="$SCRIPT_DIR/chrome-direct-shot.mjs"

URL=""; OUT=""
VIEWPORT="1920x1080"; WAIT_MS=3000; DPR=2; SESSION="jt"
FORCE_PDF=0; KEEP_PDF=0; FULL=0; CHROME="${JT_CHROME:-}"

if [ $# -lt 2 ]; then
  sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 64
fi
URL="$1"; OUT="$2"; shift 2

while [ $# -gt 0 ]; do
  case "$1" in
    --viewport)  VIEWPORT="$2"; shift 2 ;;
    --wait)      WAIT_MS="$2"; shift 2 ;;
    --dpr)       DPR="$2"; shift 2 ;;
    --session)   SESSION="$2"; shift 2 ;;
    --full)      FULL=1; shift ;;
    --force-pdf) FORCE_PDF=1; shift ;;
    --keep-pdf)  KEEP_PDF=1; shift ;;
    --chrome)    CHROME="$2"; shift 2 ;;
    *) echo "未知选项: $1" >&2; exit 64 ;;
  esac
done

for bin in agent-browser node; do
  command -v "$bin" >/dev/null 2>&1 || { echo "缺少依赖: $bin" >&2; exit 69; }
done

mkdir -p "$(dirname "$OUT")"
VW="${VIEWPORT%x*}"; VH="${VIEWPORT#*x}"

LOCK_STATE="UNKNOWN"
if [ -x "$DETECT" ]; then
  LOCK_STATE=$("$DETECT" 2>/dev/null) || true
fi

FULL_FLAG=""
[ "$FULL" = "1" ] && FULL_FLAG="--full"

timer() {
  if command -v timeout >/dev/null 2>&1; then echo "timeout $1";
  elif command -v gtimeout >/dev/null 2>&1; then echo "gtimeout $1";
  else echo ""; fi
}

screenshot_ok() { [ -s "$OUT" ] && return 0 || return 1; }

# ============ 路径一：系统 Chrome 直连（新，锁屏可用） ============
try_chrome_direct() {
  [ -f "$CHROMESHOT" ] || return 1
  command -v magick >/dev/null 2>&1 || [ "$FULL" = "0" ] || return 1
  local T; T=$(timer 90)
  local R
  if [ -n "$CHROME" ]; then
    R=$($T node "$CHROMESHOT" "$URL" "$OUT" \
          --width="$VW" --height="$VH" --dpr="$DPR" $FULL_FLAG --chrome="$CHROME" 2>&1) || {
      echo "  chrome-direct 失败: $(printf '%s' "$R" | tail -1)" >&2
      return 1
    }
  else
    R=$($T node "$CHROMESHOT" "$URL" "$OUT" \
          --width="$VW" --height="$VH" --dpr="$DPR" $FULL_FLAG 2>&1) || {
      echo "  chrome-direct 失败: $(printf '%s' "$R" | tail -1)" >&2
      return 1
    }
  fi
  screenshot_ok
}

# ============ 路径二：agent-browser 原生 screenshot ============
try_agent_screenshot() {
  agent-browser --session "$SESSION" --allow-file-access open "$URL" >/dev/null 2>&1 || return 1
  agent-browser --session "$SESSION" set viewport "$VW" "$VH" >/dev/null 2>&1 || true
  [ "$WAIT_MS" -gt 0 ] && agent-browser --session "$SESSION" wait "$WAIT_MS" >/dev/null 2>&1
  local T; T=$(timer 45)
  local SHOT_FLAG=""; [ "$FULL" = "1" ] && SHOT_FLAG="--full"
  $T agent-browser --session "$SESSION" screenshot $SHOT_FLAG "$OUT" >/dev/null 2>&1 || return 1
  screenshot_ok
}

# ============ 路径三：printToPDF → pdftoppm ============
try_pdf() {
  command -v pdftoppm >/dev/null 2>&1 || { echo "  PDF 路径缺少 pdftoppm" >&2; return 1; }
  agent-browser --session "$SESSION" --allow-file-access open "$URL" >/dev/null 2>&1 || return 1
  agent-browser --session "$SESSION" set viewport "$VW" "$VH" >/dev/null 2>&1 || true
  [ "$WAIT_MS" -gt 0 ] && agent-browser --session "$SESSION" wait "$WAIT_MS" >/dev/null 2>&1

  local CDP_WS CDP_HOST PDF_TMP PDF_JSON TARGET_W TARGET_H DPI
  CDP_WS=$(agent-browser --session "$SESSION" get cdp-url 2>/dev/null | tail -1)
  [ -z "$CDP_WS" ] && return 1
  CDP_HOST=$(printf '%s' "$CDP_WS" | sed -E 's#^ws://##; s#/devtools/.*$##')

  PDF_TMP="$(mktemp -t jt-shot-XXXXXX).pdf"
  PDF_JSON=$(node "$PDFSHOT" "$CDP_HOST" "$PDF_TMP" 2>/dev/null) || { rm -f "$PDF_TMP"; return 1; }

  TARGET_W=$(printf '%s' "$PDF_JSON" | sed -nE 's/.*"width":([0-9]+).*/\1/p')
  TARGET_H=$(printf '%s' "$PDF_JSON" | sed -nE 's/.*"height":([0-9]+).*/\1/p')

  DPI=$((96 * DPR))
  pdftoppm -png -r "$DPI" -singlefile "$PDF_TMP" "${OUT%.png}" >/dev/null 2>&1 || { rm -f "$PDF_TMP"; return 1; }

  if [ -n "$TARGET_W" ] && [ -n "$TARGET_H" ] && command -v magick >/dev/null 2>&1; then
    magick "$OUT" -gravity NorthWest -crop "$((TARGET_W * DPR))x$((TARGET_H * DPR))+0+0" +repage "$OUT" 2>/dev/null || true
  fi

  [ "$KEEP_PDF" = "1" ] && cp "$PDF_TMP" "${OUT%.png}.pdf"
  rm -f "$PDF_TMP"
  screenshot_ok
}

# ============ 调度 ============
if [ "$FORCE_PDF" = "1" ]; then
  try_pdf && { echo "OK path=pdf locked=$LOCK_STATE out=$OUT"; exit 0; }
  echo "ERROR PDF 路径失败" >&2; exit 1
fi

if [ "$LOCK_STATE" = "LOCKED" ] || [ "$LOCK_STATE" = "UNKNOWN" ]; then
  # 锁屏：系统 Chrome 直连优先（实测 29–120ms，保真度高于 PDF）
  if try_chrome_direct; then
    echo "OK path=chrome-direct locked=$LOCK_STATE out=$OUT"; exit 0
  fi
  echo "WARN chrome-direct 不可用，回退 PDF 路径" >&2
  if try_pdf; then
    echo "OK path=pdf locked=$LOCK_STATE out=$OUT"; exit 0
  fi
  echo "WARN PDF 路径不可用，最后尝试 agent-browser screenshot" >&2
  if try_agent_screenshot; then
    echo "OK path=screenshot locked=$LOCK_STATE out=$OUT"; exit 0
  fi
  echo "ERROR 所有截图路径均失败" >&2; exit 1
fi

# 未锁屏：走 agent-browser 原生路径
if try_agent_screenshot; then
  echo "OK path=screenshot locked=$LOCK_STATE out=$OUT"; exit 0
fi
echo "WARN screenshot 失败，回退 chrome-direct" >&2
if try_chrome_direct; then
  echo "OK path=chrome-direct locked=$LOCK_STATE out=$OUT"; exit 0
fi
if try_pdf; then
  echo "OK path=pdf locked=$LOCK_STATE out=$OUT"; exit 0
fi
echo "ERROR 所有截图路径均失败" >&2; exit 1
