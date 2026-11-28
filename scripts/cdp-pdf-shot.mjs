#!/usr/bin/env node
/**
 * 锁屏安全截图：CDP printToPDF → pdftoppm → PNG
 *
 * 为什么不用 Page.captureScreenshot：
 *   macOS 锁屏后 WindowServer 停止为普通进程产出新的 IOSurface 帧，
 *   captureScreenshot 会无限挂起且无任何错误返回；printToPDF 走排版引擎，不受影响。
 *
 * 关键设置：
 *   - Emulation.setEmulatedMedia({media:'screen'})：不加会走 @media print，
 *     侧栏/按钮等元素被隐藏，截出来的图与实际网页不一致。
 *   - paperWidth/Height 按 cssContentSize 精确换算（px/96 得英寸），
 *     margin 全 0，保证整页一张图、无分页、无留白。
 *
 * 用法：
 *   node cdp-pdf-shot.mjs <cdp-host:port> <输出.pdf> [--scale=N]
 *   CDP 地址获取：agent-browser --session <name> get cdp-url
 *                （取 ws://host:port/devtools/... 中的 host:port）
 */

const [, , base, outPath, ...flags] = process.argv;
if (!base || !outPath) {
  console.error('用法: node cdp-pdf-shot.mjs <host:port> <out.pdf> [--scale=N]');
  process.exit(64);
}
const scaleFlag = flags.find(f => f.startsWith('--scale='));
const scale = scaleFlag ? Number(scaleFlag.split('=')[1]) : 1;

const TIMEOUT_MS = 120000;

const withTimeout = (p, label, ms = TIMEOUT_MS) =>
  Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms)),
  ]);

let ws;
try {
  const targets = await withTimeout(
    fetch(`http://${base}/json/list`).then(r => r.json()),
    '获取 CDP targets',
    15000
  );
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('未找到 page target');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await withTimeout(
    new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('CDP WebSocket 连接失败')), { once: true });
    }),
    '连接 CDP',
    15000
  );

  const pending = new Map();
  let id = 0;
  const call = (method, params = {}) =>
    withTimeout(
      new Promise((resolve, reject) => {
        const myId = ++id;
        pending.set(myId, { resolve, reject });
        ws.send(JSON.stringify({ id: myId, method, params }));
      }),
      method,
      method === 'Page.printToPDF' ? TIMEOUT_MS : 30000
    );

  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  });

  await call('Page.enable');

  // 关键：强制 screen 媒体，避免 @media print 隐藏元素
  await call('Emulation.setEmulatedMedia', { media: 'screen' });

  const metrics = await call('Page.getLayoutMetrics');
  const cs = metrics.cssContentSize;
  if (!cs || !cs.width || !cs.height) throw new Error('页面内容尺寸无效');

  // 纸张尺寸与 CSS 内容尺寸一致。注意 PDF 内部以 pt 存储、存在量化误差，
  // 实际渲染高度可能比目标多 1px，由调用方（jt-shot.sh）按 contentSize 裁切校正。
  const pdf = await call('Page.printToPDF', {
    printBackground: true,
    paperWidth: cs.width / 96,
    paperHeight: cs.height / 96,
    marginTop: 0,
    marginBottom: 0,
    marginLeft: 0,
    marginRight: 0,
    scale,
    preferCSSPageSize: false,
  });

  const fs = await import('node:fs');
  const buf = Buffer.from(pdf.data, 'base64');
  fs.writeFileSync(outPath, buf);

  console.log(
    JSON.stringify({
      ok: true,
      pdf: outPath,
      bytes: buf.length,
      contentSize: { width: cs.width, height: cs.height },
    })
  );
  process.exit(0);
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: String(err.message || err) }));
  process.exit(1);
} finally {
  try { ws && ws.close(); } catch {}
}
