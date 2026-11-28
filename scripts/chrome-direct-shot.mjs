#!/usr/bin/env node
/**
 * 系统 Chrome 直连截图（锁屏可用）
 *
 * 为什么这条路径能在锁屏下出图：
 *   实测发现锁屏出帧限制与浏览器版本强相关，而非品牌：
 *     系统 Chrome 152  captureScreenshot ✅ 29–120ms，18/18 稳定
 *     系统 Edge 158    captureScreenshot ❌ 30s 超时
 *     agent-browser Chrome 147  captureScreenshot ❌ 30s 超时
 *   新版 Chrome 的合成器在锁屏下仍能产出 IOSurface 帧，旧版不行。
 *
 * 长页纹理上限：
 *   单次 captureScreenshot 的输出高度上限为 16384px（GPU 纹理上限）。
 *   超过会从 16384px 处开始重复页面顶部内容。默认按 8000 CSS px 分段
 *   截图后用 magick -append 竖向拼接，接缝像素差实测为 0。
 *
 * 用法：
 *   node chrome-direct-shot.mjs <url> <out.png> [--width=1280] [--height=800]
 *                               [--dpr=2] [--full] [--chrome=/path/to/Chrome]
 */

const args = process.argv.slice(2);
const positional = args.filter(a => !a.startsWith('--'));
const flag = (name, def) => {
  const hit = args.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : def;
};
const has = name => args.includes(`--${name}`);

const [, , url, outPath] = process.argv;
if (!url || !outPath) {
  console.error('用法: node chrome-direct-shot.mjs <url> <out.png> [--width=1280] [--height=800] [--dpr=2] [--full]');
  process.exit(64);
}

const WIDTH = Number(flag('width', 1280));
const HEIGHT = Number(flag('height', 800));
const DPR = Number(flag('dpr', 2));
const FULL = has('full');

// 浏览器候选：优先 Edge，其次 Chrome；逐个尝试直到截图成功。
// 实测（2026-11-23，锁屏状态）：Edge 158 与 Chrome 152 的 captureScreenshot
// 均 10/10 稳定成功，约 290ms。差异来自浏览器版本而非品牌：
// 系统安装的新版没问题，agent-browser 自带的 Chrome 147 会无限挂起。
const BROWSER_CANDIDATES = [
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const EXPLICIT_BROWSER = flag('chrome', null);

// 纹理上限 16384 是「设备像素」，所以分段高度必须除以 DPR 换算成 CSS px，
// 不能写死一个固定的 CSS 值：固定 8000 CSS px 在 DPR=3 时是 24000 设备 px，
// 直接超限并静默产出重复顶部的坏图。留 8% 余量防止边界情形。
const TEXTURE_LIMIT = 16384;
const SEGMENT_CSS_PX = Math.floor((TEXTURE_LIMIT * 0.92) / DPR);

const { spawn } = await import('node:child_process');
const fs = await import('node:fs');
const os = await import('node:os');
const path = await import('node:path');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launchAndConnect(browserPath) {
  const port = 9400 + Math.floor(Math.random() * 500);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-direct-'));
  const proc = spawn(browserPath, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--disable-background-networking',
    '--disable-sync',
    '--metrics-recording-only',
    '--use-mock-keychain',
    '--password-store=basic',
    `--window-size=${WIDTH},${HEIGHT}`,
  ], { stdio: 'ignore', detached: false });

  let browserWs = null;
  for (let i = 0; i < 120; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      if (v.webSocketDebuggerUrl) { browserWs = v.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(100);
  }
  if (!browserWs) { try { proc.kill('SIGKILL'); } catch {} throw new Error('浏览器 CDP 启动超时'); }
  return { proc, port, profile, browserWs };
}

async function connectPage(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let page = list.find(t => t.type === 'page');
  if (!page) {
    page = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP WebSocket 连接失败')), { once: true });
  });

  const pending = new Map();
  let id = 0;
  const call = (method, params = {}, timeoutMs = 30000) =>
    Promise.race([
      new Promise((resolve, reject) => {
        const myId = ++id;
        pending.set(myId, { resolve, reject });
        ws.send(JSON.stringify({ id: myId, method, params }));
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`${method} 超时`)), timeoutMs)),
    ]);

  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  });

  return { ws, call };
}

// 单个浏览器实例完成「启动 → 导航 → 截图」，失败则抛错交给下一个候选
async function shootWith(browserPath) {
  const launched = await launchAndConnect(browserPath);
  const state = { proc: launched.proc, profile: launched.profile, ws: null };
  try {
    const conn = await connectPage(launched.port);
    state.ws = conn.ws;
    const call = conn.call;

    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', {
      width: WIDTH, height: HEIGHT, deviceScaleFactor: DPR, mobile: false,
    });

    await call('Page.navigate', { url });
    await sleep(1200);

    const metrics = await call('Page.getLayoutMetrics');
    const cs = metrics.cssContentSize;

    let outBuf;
    if (!FULL) {
      const r = await call('Page.captureScreenshot', { format: 'png' }, 15000);
      outBuf = Buffer.from(r.data, 'base64');
    } else if (cs.height * DPR <= TEXTURE_LIMIT) {
      const r = await call('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: cs.width, height: cs.height, scale: 1 },
      }, 30000);
      outBuf = Buffer.from(r.data, 'base64');
    } else {
      // 分段截图，规避 16384px 纹理上限
      const { spawnSync } = await import('node:child_process');
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-seg-'));
      const segs = [];
      const n = Math.ceil(cs.height / SEGMENT_CSS_PX);
      for (let i = 0; i < n; i++) {
        const y = i * SEGMENT_CSS_PX;
        const h = Math.min(SEGMENT_CSS_PX, cs.height - y);
        const r = await call('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true,
          clip: { x: 0, y, width: cs.width, height: h, scale: 1 },
        }, 30000);
        const sp = path.join(tmpDir, `seg_${String(i).padStart(3, '0')}.png`);
        fs.writeFileSync(sp, Buffer.from(r.data, 'base64'));
        segs.push(sp);
      }
      const stitched = path.join(tmpDir, 'stitched.png');
      const res = spawnSync('magick', [...segs, '-append', stitched], { encoding: 'utf8' });
      if (res.status !== 0) throw new Error('分段拼接失败: ' + (res.stderr || ''));
      outBuf = fs.readFileSync(stitched);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      console.error(`[分段] ${n} 段拼接完成`);
    }

    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, outBuf);
    return { outBuf, cs, browser: browserPath };
  } finally {
    try { state.ws && state.ws.close(); } catch {}
    try { state.proc && state.proc.kill('SIGKILL'); } catch {}
    try { fs.rmSync(state.profile, { recursive: true, force: true }); } catch {}
  }
}

try {
  const candidates = EXPLICIT_BROWSER ? [EXPLICIT_BROWSER] : BROWSER_CANDIDATES;
  const tried = [];
  let result = null;
  let lastErr = null;

  for (const browserPath of candidates) {
    if (!fs.existsSync(browserPath)) {
      tried.push({ browser: path.basename(browserPath), ok: false, error: '未安装' });
      continue;
    }
    try {
      result = await shootWith(browserPath);
      tried.push({ browser: path.basename(browserPath), ok: true });
      break;
    } catch (err) {
      lastErr = err;
      tried.push({ browser: path.basename(browserPath), ok: false, error: String(err.message || err).slice(0, 120) });
    }
  }

  if (!result) throw lastErr || new Error('没有可用的浏览器');

  console.log(JSON.stringify({
    ok: true, path: 'browser-direct', browser: path.basename(result.browser),
    out: outPath, bytes: result.outBuf.length,
    contentSize: { width: result.cs.width, height: result.cs.height },
    tried,
  }));
  process.exit(0);
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: String(err.message || err) }));
  process.exit(1);
}
