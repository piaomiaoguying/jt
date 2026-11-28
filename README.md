# JT Screenshot

[![tests](https://github.com/piaomiaoguying/jt/actions/workflows/test.yml/badge.svg)](https://github.com/piaomiaoguying/jt/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

一个 Claude Code 用的网页/HTML 截图 skill。统一入口是 `scripts/jt-shot.sh`：未锁屏时走 `agent-browser`；macOS 锁屏时优先直接拉起系统 Edge/Chrome，通过 CDP 截图；失败时再退回 `printToPDF → pdftoppm`。

## 为什么需要它

- macOS 锁屏后，旧版 Chromium 的 `Page.captureScreenshot` 可能无限挂起，不报错也不返回。
- 不同截图路径对 `position: fixed`、`@media print` 和长页纹理上限的行为不同。
- React/antd/Babel 页面依赖外部 CDN 时，直接截本地 HTML 容易得到空白图。

这个 skill 把这些处理收敛到一个入口，并保留可回退的截图路径。

## 平台与依赖

**macOS only**。锁屏检测、系统 Edge/Chrome 路径和 `osascript` 相关逻辑都是 macOS 实现。

| 依赖 | 用途 | 安装 |
|---|---|---|
| Node.js | 运行 CDP 脚本 | `brew install node` 或 nvm |
| `agent-browser` | 未锁屏截图、CDP 连接 | `npm install -g agent-browser` |
| Microsoft Edge 或 Google Chrome | 锁屏时系统浏览器直连截图 | 安装任意一个；路径可用 `JT_CHROME` / `--chrome` 指定 |
| Poppler | `pdftoppm`，PDF 转 PNG | `brew install poppler` |
| ImageMagick | `magick` 拼接/裁切，`compare` 对比 | `brew install imagemagick` |

安装后确认：

```bash
node --version
agent-browser --version
command -v magick
command -v pdftoppm
```

本 skill 在 `agent-browser 0.31.1`、系统 Edge/Chrome 的 macOS 环境验证过；浏览器版本变化后，锁屏路径的可用性可能变化。

## 安装为 Claude Code skill

```bash
git clone https://github.com/piaomiaoguying/jt.git
mkdir -p ~/.claude/skills
ln -s "$PWD/jt" ~/.claude/skills/jt
```

下面的 `<SKILLS_DIR>` 指你的 skill 安装目录；Claude Code 默认是 `~/.claude/skills`，使用 cc-switch 时可能是 `~/.cc-switch/skills`。

## 用法

```bash
<SKILLS_DIR>/jt/scripts/jt-shot.sh "<URL 或 file://路径>" "$OUT_DIR/<文件名>.png" \
  --viewport 1920x1080 --wait 3000
```

常用参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--viewport WxH` | `1920x1080` | 视口尺寸 |
| `--wait MS` | `3000` | 页面加载后等待；Babel/JSX 页面建议 `8000` |
| `--dpr N` | `2` | 输出像素密度 |
| `--full` | 关 | 整页截图 |
| `--session NAME` | `jt` | agent-browser 会话名 |
| `--chrome PATH` | 自动 | 指定系统 Edge/Chrome；也可设 `JT_CHROME` |
| `--force-pdf` | 关 | 强制走 PDF 路径 |
| `--keep-pdf` | 关 | 保留中间 PDF |

成功时输出：

```text
OK path=<screenshot|chrome-direct|pdf> locked=<LOCKED|UNLOCKED> out=<路径>
```

单独检查锁屏：

```bash
<SKILLS_DIR>/jt/scripts/detect-lock.sh
# LOCKED / UNLOCKED / UNKNOWN；退出码 0/1/2
```

## 输出目录

默认遵循 Claude Code 的需求上下文：

- 用户明确指定目录 → 用指定目录；
- 有需求上下文 → 输出到该需求目录下的 `pic/`；
- 没有上下文 → `${JT_OUTPUT_DIR:-${TMPDIR:-/tmp}/jt-screenshots}`。

可配置：

```bash
export JT_OUTPUT_DIR="$HOME/Pictures/jt"
export JT_REQUIREMENTS_DIR="$HOME/Documents/requirements"   # 仅用于识别需求根目录，可留空
```

**禁止在代码仓库内创建 `pic/` 或写截图**；如果当前目录是 Git 仓库，请把输出目录指到仓库外。

## 截图路径

```text
未锁屏
  └─ agent-browser screenshot
       └─ 失败 → 系统 Edge/Chrome CDP
            └─ 失败 → printToPDF → pdftoppm

锁屏
  └─ 系统 Edge/Chrome CDP captureScreenshot
       └─ 失败 → agent-browser printToPDF → pdftoppm
            └─ 失败 → agent-browser screenshot（通常不可用）
```

长页超过 16384 设备像素时会分段截图并用 ImageMagick 拼接；分段高度按 DPR 折算，不是固定 CSS 值。

## 测试

```bash
bash tests/test-jt.sh
```

CI 只做静态检查（shell/node 语法、帮助输出、锁屏检测、隐私路径扫描），不会启动浏览器或截真实页面。真实截图需要在 macOS 上人工验收。

## License

MIT，见 [LICENSE](LICENSE)。`agent-browser`、Edge/Chrome、Poppler 和 ImageMagick 分别遵循其自身许可证。
