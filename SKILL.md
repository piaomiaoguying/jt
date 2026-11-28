---
name: jt
description: 快速截图工具，截取网页/HTML 截图。自动处理外部 CDN 依赖和交互式弹窗。锁屏时自动切换到系统浏览器直连截图或 PDF 渲染路径，避免截图卡死。
---

# 快速截图

## 核心原则

1. **截图输出目录跟随需求上下文，不固定为当前工作目录**，按以下优先级确定：
   - 用户明确指定输出目录 → 以用户指定为准；
   - 正在为某个需求截图（已知需求目录或需求文档位置）→ 输出到该需求目录下的 `pic/`；
   - 当前工作目录位于需求根目录（`JT_REQUIREMENTS_DIR`，默认不预设）下 → 输出到当前目录的 `pic/`；
   - 无需求上下文 → 输出到 `${JT_OUTPUT_DIR:-${TMPDIR:-/tmp}/jt-screenshots}`。
   - **禁止在代码仓库内创建 `pic/` 目录或输出截图**：可用 `git rev-parse --is-inside-work-tree` 判断；代码仓库必须保持干净。

## 依赖

- macOS（锁屏检测和系统浏览器路径是 macOS 专有实现）
- Node.js
- [`agent-browser`](https://www.npmjs.com/package/agent-browser)
- 系统安装的 Microsoft Edge 或 Google Chrome
- Poppler（`pdftoppm`）与 ImageMagick（`magick`、`compare`）

完整安装命令和依赖排查见 `README.md`。
   - 截图文件名统一为 `<输出目录>/<文件名>.png`，截图前先 `mkdir -p <输出目录>`。
2. 截图失败的两个常见原因，按顺序排查：
   - **页面依赖的外部 CDN 资源（React、antd、Babel 等）加载失败**，导致 React 不渲染 → 空白截图。先内嵌资源；
   - **macOS 处于锁屏状态**，截图命令会无限挂起（无报错、无输出）。用 `scripts/jt-shot.sh` 会自动处理。

## 截图命令（统一入口）

**优先使用 `scripts/jt-shot.sh`，它会自动判断锁屏并选择正确的截图路径：**

```bash
<SKILLS_DIR>/jt/scripts/jt-shot.sh "<URL 或 file://路径>" "$OUT_DIR/<文件名>.png" \
  --viewport 1920x1080 --wait 3000
```

参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--viewport WxH` | `1920x1080` | 视口尺寸 |
| `--wait MS` | `3000` | 加载后等待毫秒（Babel/JSX 页面调到 8000） |
| `--dpr N` | `2` | 输出像素密度倍数（2 = Retina 双倍图） |
| `--session NAME` | `jt` | agent-browser 会话名 |
| `--chrome PATH` | 自动 | 指定系统 Edge/Chrome；也可设 `JT_CHROME` |
| `--full` | 关 | 整页截图（默认只截视口） |
| `--force-pdf` | 关 | 强制走 PDF 路径，用于核对不同路径是否一致 |
| `--keep-pdf` | 关 | 保留中间 PDF |

成功时输出一行 `OK path=<screenshot\|browser-direct\|pdf> locked=<LOCKED\|UNLOCKED> out=<路径>`。

### 锁屏时发生了什么（这条很重要）

锁屏后 WindowServer 对帧缓冲的配给方式改变，**旧版浏览器**（如 agent-browser 自带的 Chrome 147）的 `Page.captureScreenshot` 会无限挂起，不报错也不返回（实测 10s / 60s / 150s 均无响应）。

**但系统安装的新版浏览器不受影响**（2026-11-23 锁屏实测）：

| 浏览器 | `captureScreenshot` | `printToPDF` |
|---|---|---|
| 系统 Edge 158 | ✅ 10/10 成功，约 290ms | ❌ 报错 |
| 系统 Chrome 152 | ✅ 10/15 采样全过，约 110ms | ✅ 正常 |
| agent-browser 自带 Chrome 147 | ❌ 无限挂起 | ✅ 正常 |

**决定因素是浏览器版本，不是品牌。** 因此锁屏下的首选路径是**直接拉起系统浏览器走 CDP**，而不是绕道 PDF：

```
锁屏 → 系统 Edge/Chrome 直连 captureScreenshot（最快最准）
      → 失败则 agent-browser Chrome 147 + printToPDF → pdftoppm
```

已验证的能力边界：

- 视口截图只需 ~300ms（PDF 路径要 900ms 以上）
- 整页超过 **16384px** 时必须分段：单次截图会从 16384px 处重复页面顶部内容（GPU 纹理上限）。脚本按 8000 CSS px 分段后 `magick -append` 拼接，接缝像素差实测为 0
- PDF 路径下 `sticky` / `fixed` 按静态文档流处理；浏览器直连路径与真实网页完全一致
- PDF 路径必须强制 `Emulation.setEmulatedMedia({media:'screen'})`，否则 `@media print` 会隐藏侧栏、按钮等元素

### 锁屏期间的交互限制

`agent-browser` 自带的是 Chrome 147，其 `click` 与 `screenshot` 在锁屏下都会挂死：

| 操作 | 锁屏下 | 替代做法 |
|---|---|---|
| `agent-browser click <sel>` | ❌ 挂死 | `agent-browser eval "document.querySelector('<sel>').click()"` |
| `agent-browser screenshot` | ❌ 挂死 | `scripts/jt-shot.sh` |
| `agent-browser fill` / `type` | ✅ 正常 | — |
| `agent-browser scroll` | ✅ 正常 | — |
| `agent-browser eval` / `snapshot` / `get html` | ✅ 正常 | — |
| `agent-browser pdf` | ✅ 正常 | — |

**锁屏时一律用 `eval "el.click()"` 代替 `click`。**

### 单独检测锁屏

```bash
<SKILLS_DIR>/jt/scripts/detect-lock.sh
# 输出 LOCKED / UNLOCKED / UNKNOWN；退出码 0=锁屏 1=未锁屏 2=无法判断
```

## 工作流

### 第一步：打包外部资源 → 内嵌到 HTML

**这一步只需执行一次。** `__bundled__` 目录会自动判断是否需要重打包：如果已存在且源文件没变化，直接复用。

```bash
python3 << 'PYEOF'
import os, re, urllib.request

SRC = "<html文件所在目录>"
DST = SRC + "/__bundled__"

# 收集所有 CDN URL
cdn_urls = set()
files = [f for f in os.listdir(SRC) if f.endswith(".html")]
for fname in files:
    text = open(SRC + "/" + fname, encoding="utf-8").read()
    for m in re.finditer(r'<script[^>]*src="([^"]+)"', text): cdn_urls.add(m.group(1))
    for m in re.finditer(r'<link[^>]*href="([^"]+\.css[^"]*)"', text): cdn_urls.add(m.group(1))

# 下载（只在首次或资源缺失时下载）
os.makedirs(DST, exist_ok=True)
cache = {}
for url in sorted(cdn_urls):
    cache[url] = None
    cached_path = DST + "/__asset_" + re.sub(r'\W', '_', url)
    if os.path.exists(cached_path):
        with open(cached_path, encoding="utf-8") as f: cache[url] = f.read()
        continue
    print(f"下载: {url}")
    try:
        resp = urllib.request.urlopen(url, timeout=30)
        content = resp.read().decode("utf-8")
        with open(cached_path, "w", encoding="utf-8") as f: f.write(content)
        cache[url] = content
    except Exception as e:
        print(f"  ⚠ 失败: {e}")

# 内嵌到 HTML
for fname in files:
    out_path = DST + "/" + fname
    if os.path.exists(out_path):
        print(f"复用: {out_path}")
        continue
    text = open(SRC + "/" + fname, encoding="utf-8").read()
    for url, content in cache.items():
        if not content: continue
        if url.endswith(".css"):
            text = re.sub(r'<link[^>]*href="' + re.escape(url) + r'"[^>]*/?>',
                lambda m: f"<style>\n{content}\n</style>", text)
        else:
            text = re.sub(r'<script[^>]*src="' + re.escape(url) + r'"[^>]*>(?:</script>)?',
                lambda m: f"<script>\n{content}\n</script>", text)
    with open(out_path, "w", encoding="utf-8") as f: f.write(text)
    print(f"生成: {out_path}")

print("完成")
PYEOF
```

### 第二步：截图（可单文件 / 可增量）

先按「核心原则 1」确定输出目录：

```bash
OUT_DIR="<按核心原则1确定的截图输出目录>/pic"
mkdir -p "$OUT_DIR"
```

**全量截图**：

```bash
for f in <html文件所在目录>/__bundled__/*.html; do
  name=$(basename "$f" .html)
  <SKILLS_DIR>/jt/scripts/jt-shot.sh "file://$f" "$OUT_DIR/$name.png" --viewport 1920x1080 --wait 3000
done
```

**增量截图** —— 只截特定文件：

```bash
<SKILLS_DIR>/jt/scripts/jt-shot.sh "file://<html文件所在目录>/__bundled__/xxx.html" \
  "$OUT_DIR/xxx.png" --viewport 1920x1080 --wait 3000
```

### 第三步：清理

```bash
rm -rf <html文件所在目录>/__bundled__
agent-browser --session jt close
```

---

## 特殊场景

### 1. 表格横向滚动

`agent-browser scroll right` 滚动的是窗口，不是 antd 表格内部的滚动容器。

**正确做法：用 JS 滚动 `.ant-table-body`。**

```bash
agent-browser eval "var tb = document.querySelector('.ant-table-body'); if(tb && tb.scrollWidth > tb.clientWidth) tb.scrollLeft = tb.scrollWidth - tb.clientWidth"
```

让用户选择截图时执行这条命令，展示表格右侧列。

### 2. 点击弹窗/模态框

**锁屏时 `click` 会挂死，统一用 `eval` 点击：**

```bash
agent-browser snapshot -i                    # 查看交互元素 ref
agent-browser eval "document.querySelectorAll('td:last-child a')[0].click()"
agent-browser wait 2000                      # 等弹窗出现
<SKILLS_DIR>/jt/scripts/jt-shot.sh "file://<页面>" "$OUT_DIR/xxx.png"
```

`agent-browser click @e108` 仅在**未锁屏**时可用。

### 3. Babel/JSX 页面（如 `type="text/babel"`）

Babel 被内嵌后仍需在浏览器中编译 JSX → JS，需要更长等待时间：

```bash
WAIT=8000    # 而非 3000
<SKILLS_DIR>/jt/scripts/jt-shot.sh "file://$f" "$OUT_DIR/$name.png" --wait $WAIT
```

检测方式：

```bash
if grep -q 'type="text/babel"' "<文件路径>"; then WAIT=8000; else WAIT=3000; fi
```

### 4. 需要精确对比两条路径的输出

```bash
<SKILLS_DIR>/jt/scripts/jt-shot.sh "<URL>" /tmp/a.png --force-pdf
<SKILLS_DIR>/jt/scripts/jt-shot.sh "<URL>" /tmp/b.png   # 未锁屏时走 screenshot
compare /tmp/a.png /tmp/b.png /tmp/diff.png
```

已知差异：PDF 路径按静态文档流处理，`position: fixed` 元素只出现一次（不会在每屏重复），这正是整页截图期望的效果。

---

## 一句话总结

**截图先跑 `<SKILLS_DIR>/jt/scripts/jt-shot.sh`，它自己判断锁屏并挑选路径：未锁屏走 agent-browser，锁屏优先拉起系统 Edge/Chrome 直连截图（约 300ms），再不行才退回 printToPDF → pdftoppm。锁屏时绝不直接调 `agent-browser screenshot` 和 `click`，改用本脚本和 `eval "el.click()"`。**
