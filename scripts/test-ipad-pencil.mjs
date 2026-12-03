import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anchorFromPoints, anchorsOverlap, isPalmGeometryOrTiming } from "../lib/pencil-core.ts";

// 1. Unit tests for palm rejection and Pencil geometry helpers.
assert.equal(isPalmGeometryOrTiming({ pointerType: "pen", width: 60, height: 60 }, 1000, true, 999), false);
assert.equal(isPalmGeometryOrTiming({ pointerType: "mouse", width: 60, height: 60 }, 1000, true, 999), false);
assert.equal(isPalmGeometryOrTiming({ pointerType: "touch", width: 12, height: 12 }, 1000, true, 999), true, "Touch while pen is active is palm");
assert.equal(isPalmGeometryOrTiming({ pointerType: "touch", width: 52, height: 48 }, 5000, false, 0), true, "Large touch contact area is palm");
assert.equal(isPalmGeometryOrTiming({ pointerType: "touch", width: 12, height: 12 }, 1200, false, 1000), true, "Touch within grace window after pen is palm");
assert.equal(isPalmGeometryOrTiming({ pointerType: "touch", width: 12, height: 12 }, 1600, false, 1000), false, "Normal finger touch after grace window is allowed");

const texts = new Map([
  ["b1", "First paragraph of chalk."],
  ["b2", "Second paragraph follows."],
]);
const order = new Map([
  ["b1", 0],
  ["b2", 1],
]);

const fwd = anchorFromPoints({ b: "b1", o: 0 }, { b: "b1", o: 15 }, texts, order);
assert.equal(fwd?.quote, "First paragraph");
const rev = anchorFromPoints({ b: "b1", o: 15 }, { b: "b1", o: 0 }, texts, order);
assert.deepEqual(rev, fwd, "Reverse Pencil drag normalizes into reading order");
const multi = anchorFromPoints({ b: "b2", o: 6 }, { b: "b1", o: 19 }, texts, order);
assert.equal(multi?.quote, "chalk.\n\nSecond");
assert.equal(anchorFromPoints({ b: "b1", o: 5 }, { b: "b1", o: 5 }, texts, order), null);
assert.equal(anchorsOverlap({ start: { b: "b1", o: 0 }, end: { b: "b1", o: 10 } }, { start: { b: "b1", o: 8 }, end: { b: "b1", o: 16 } }, order), true);
assert.equal(anchorsOverlap({ start: { b: "b1", o: 0 }, end: { b: "b1", o: 10 } }, { start: { b: "b1", o: 10 }, end: { b: "b1", o: 16 } }, order), false);

// 2. Headless Chromium iPad + Apple Pencil E2E test.
const skipBrowser = process.argv.includes("--unit-only");
if (skipBrowser) {
  console.log("PASS: Apple Pencil unit tests.");
  process.exit(0);
}

const portNum = 3106;
const baseUrl = process.env.GLOSS_TEST_URL || `http://127.0.0.1:${portNum}`;
let app = null;
let appOut = "";
if (!process.env.GLOSS_TEST_URL) {
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(portNum)], {
    env: { ...process.env, NEXT_PUBLIC_DESKTOP_LOCAL: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  app.stdout.on("data", (c) => (appOut += c));
  app.stderr.on("data", (c) => (appOut += c));
}

const profile = await mkdtemp(join(tmpdir(), "gloss-pencil-"));
const chrome = spawn(
  process.env.CHROMIUM_PATH || "/usr/bin/chromium",
  ["--headless", "--no-sandbox", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", "--user-data-dir=" + profile],
  { stdio: "ignore" }
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;

try {
  if (app) {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (app.exitCode !== null) throw new Error(appOut);
      try {
        ready = (await fetch(baseUrl + "/api/desktop-health")).ok;
      } catch {}
      if (ready) break;
      await sleep(250);
    }
    assert.ok(ready, appOut);
  }

  let devPort;
  for (let i = 0; i < 50; i++) {
    try {
      devPort = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0];
      break;
    } catch {
      await sleep(100);
    }
  }
  assert.ok(devPort, "Chromium debugging port ready");
  const tab = await (await fetch(`http://127.0.0.1:${devPort}/json/new?about:blank`, { method: "PUT" })).json();
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let msgId = 0;
  const waiting = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++msgId;
      const timer = setTimeout(() => {
        waiting.delete(n);
        reject(Error("CDP timed out: " + method));
      }, 60000);
      waiting.set(n, (m) => {
        clearTimeout(timer);
        m.error ? reject(m.error) : resolve(m.result);
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const until = async (expression) => {
    for (let i = 0; i < 120; i++) {
      if (await evaluate(expression)) return;
      await sleep(150);
    }
    throw Error("Timed out: " + expression);
  };

  // Emulate iPad Air landscape with touch screen.
  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 820, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Page.navigate", { url: baseUrl + "/read/on-a-piece-of-chalk" });
  await until(`document.querySelectorAll('.prose-read .blk[data-type="p"] .blk-text').length > 10`);
  await until(`Object.keys(document.querySelector('button[aria-label="Appearance and answers"]') || {}).some(k => k.startsWith('__reactProps$'))`);
  await sleep(150);

  // Before any Pencil event, Pencil toolbar stays completely hidden.
  assert.equal(await evaluate(`!!document.querySelector('.pencil-bar')`), false, "Pencil bar stays hidden before pen input");

  // Trigger Apple Pencil hover -> activates Pencil mode & reveals floating toolbar.
  await evaluate(`window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'pen', clientX: 200, clientY: 200, bubbles: true }))`);
  await until(`!!document.querySelector('.pencil-bar')`);
  assert.equal(await evaluate(`document.documentElement.dataset.pencil`), "true");
  assert.ok((await evaluate(`document.querySelector('.composer input').getBoundingClientRect().height`)) >= 44, "Scribble input height >= 44px");

  // Verify PencilBar is docked cleanly on the right edge and never overlaps Composer on landscape OR portrait iPad.
  for (const [w, h] of [[1180, 820], [744, 1133]]) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    await sleep(150);
    const layout = await evaluate(`(() => {
      const pb = document.querySelector('.pencil-bar').getBoundingClientRect();
      const cf = document.querySelector('.composer form').getBoundingClientRect();
      const overlapX = Math.min(pb.right, cf.right) - Math.max(pb.left, cf.left);
      const overlapY = Math.min(pb.bottom, cf.bottom) - Math.max(pb.top, cf.top);
      return {
        pbRightGap: ${w} - pb.right,
        pbBottom: pb.bottom,
        cfTop: cf.top,
        overlaps: overlapX > 0 && overlapY > 0,
      };
    })()`);
    assert.equal(layout.overlaps, false, `PencilBar must never overlap Composer on ${w}x${h}: ${JSON.stringify(layout)}`);
    assert.ok(layout.pbRightGap <= 28, `PencilBar should dock neatly near right edge on ${w}x${h}: ${JSON.stringify(layout)}`);
    assert.ok(layout.cfTop - layout.pbBottom >= 40, `PencilBar stays well clear of Composer on ${w}x${h}: ${JSON.stringify(layout)}`);
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 820, deviceScaleFactor: 2, mobile: true });
  await sleep(150);

  // Verify switching themes updates Safari meta[name="theme-color"], PencilBar, and Lens colors immediately.
  const themeCheck = await evaluate(`(async () => {
    const toggle = document.querySelector('button[aria-label="Appearance and answers"]');
    toggle.click();
    await new Promise(r => setTimeout(r, 120));
    const pick = async (label) => {
      const btn = Array.from(document.querySelectorAll('.appearance-settings button')).find(b => b.textContent.trim().endsWith(label));
      btn.click();
      await new Promise(r => setTimeout(r, 150));
      const meta = document.querySelector('meta[name="theme-color"]')?.content;
      const lensBg = getComputedStyle(document.documentElement).getPropertyValue('--lens-bg').trim();
      const pencilBg = getComputedStyle(document.querySelector('.pencil-bar')).backgroundColor;
      return { theme: document.documentElement.dataset.theme, meta, lensBg, pencilBg };
    };
    const sepia = await pick('Sepia');
    const night = await pick('Night');
    const paper = await pick('Paper');
    return { sepia, night, paper };
  })()`);
  await until(`!document.documentElement.classList.contains('theme-swap')`);
  await evaluate(`document.querySelector('button[aria-label="Appearance and answers"]').click()`);
  await until(`!document.querySelector('.appearance-settings')`);
  assert.equal(themeCheck.sepia.theme, "sepia");
  assert.equal(themeCheck.sepia.meta, "#f1e6cf", "Sepia updates theme-color meta");
  assert.equal(themeCheck.night.theme, "night");
  assert.equal(themeCheck.night.meta, "#151412", "Night updates theme-color meta");
  assert.notEqual(themeCheck.sepia.lensBg, themeCheck.night.lensBg, "Lens toolbar adapts to theme");
  assert.notEqual(themeCheck.sepia.lensBg, themeCheck.paper.lensBg, "Sepia & Paper lens toolbars have distinct theme tones");
  assert.notEqual(themeCheck.sepia.pencilBg, themeCheck.night.pencilBg, "PencilBar adapts immediately to theme");

  // Collapsing PencilBar renders a clean circular button without a square backdrop box on touch screens.
  await evaluate(`document.querySelector('.pencil-bar button[aria-label="Minimize Pencil toolbar"]').click()`);
  await until(`document.documentElement.dataset.pencilBar === 'mini'`);
  const miniBox = await evaluate(`(() => {
    const wrap = document.querySelector('.pencil-bar');
    const btn = wrap?.querySelector('button');
    const ws = getComputedStyle(wrap);
    const bs = getComputedStyle(btn);
    return {
      wrapBg: ws.backgroundColor,
      wrapRadius: parseFloat(ws.borderTopLeftRadius),
      btnRadius: parseFloat(bs.borderTopLeftRadius),
      w: Math.round(btn.getBoundingClientRect().width),
      h: Math.round(btn.getBoundingClientRect().height),
    };
  })()`);
  assert.equal(miniBox.wrapBg, "rgba(0, 0, 0, 0)", "Collapsed Pencil wrapper must not paint a square background box");
  assert.ok(miniBox.btnRadius >= 20 && miniBox.wrapRadius >= 20, `Collapsed Pencil button must be circular, got ${JSON.stringify(miniBox)}`);
  assert.equal(miniBox.w, miniBox.h, "Collapsed Pencil button must be a perfect circle");
  await evaluate(`document.querySelector('.pencil-bar button').click()`);
  await until(`document.documentElement.dataset.pencilBar === 'open'`);

  // Focusing Composer hides PencilBar so keyboard docking never collides with it.
  await evaluate(`document.querySelector('.composer input').focus()`);
  await until(`document.documentElement.dataset.composerFocused === 'true'`);
  await until(`getComputedStyle(document.querySelector('.pencil-bar')).opacity === '0'`);
  await evaluate(`document.querySelector('.composer input').blur()`);
  await until(`!document.documentElement.dataset.composerFocused`);

  // Locate a visible paragraph line to drag across with Apple Pencil.
  const strokeCoords = await evaluate(`(() => {
    const p = Array.from(document.querySelectorAll('.prose-read .blk[data-type="p"] .blk-text')).find(el => {
      const r = el.getBoundingClientRect();
      return r.top > 120 && r.top < 620 && el.textContent.length > 60;
    });
    const r = p.getBoundingClientRect();
    return { x1: r.left + 12, y1: r.top + 14, x2: r.left + Math.min(260, r.width - 12), y2: r.top + 14 };
  })()`);

  // Test 1: Direct Pencil drag in Select mode floats Lens right beside text (NOT docked at bottom)
  // and exposes all actions directly (no hidden More menu).
  await evaluate(`(() => {
    const target = document.elementFromPoint(${strokeCoords.x1}, ${strokeCoords.y1});
    target.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x1}, clientY: ${strokeCoords.y1}, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x2}, clientY: ${strokeCoords.y2}, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x2}, clientY: ${strokeCoords.y2}, bubbles: true }));
  })()`);
  await until(`!!document.querySelector('.lens')`);
  assert.equal(await evaluate(`document.documentElement.hasAttribute('data-lens-docked')`), false, "Pencil selection floats Lens beside passage instead of docking at bottom");
  for (const label of ["Explain", "Dictionary", "Analyze", "Illustrate", "Fact-check", "Related", "Counterpoint", "Note"]) {
    assert.ok(await evaluate(`document.querySelector('.lens').textContent.includes(${JSON.stringify(label)})`), `Lens exposes ${label} directly without collapsing`);
  }
  assert.equal(await evaluate(`!!document.querySelector('.lens [aria-label="More actions"]')`), false, "Wide screen does not collapse actions into More menu");

  // Narrow screen (< 720px) collapses extra actions back into More menu.
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await until(`!!document.querySelector('.lens [aria-label="More actions"]')`);
  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 820, deviceScaleFactor: 2, mobile: true });
  await until(`!document.querySelector('.lens [aria-label="More actions"]')`);

  // Test 2: Palm touch outside Lens does NOT dismiss Lens.
  await evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', width: 56, height: 52, clientX: 40, clientY: 400, bubbles: true }))`);
  await sleep(120);
  assert.equal(await evaluate(`!!document.querySelector('.lens')`), true, "Palm touch must not dismiss Lens");

  // Dismiss Lens cleanly with normal pen tap outside.
  await evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'pen', clientX: 40, clientY: 400, bubbles: true }))`);
  await until(`!document.querySelector('.lens')`);

  // Test 3: Instant Highlighter mode works even while Composer is focused (prevents mid-stroke jump, then blurs cleanly).
  await evaluate(`document.querySelector('.pencil-bar button[aria-label="Highlight"]').click()`);
  await until(`!!document.querySelector('.pencil-bar [aria-label="Highlight in Green"]')`);
  await evaluate(`document.querySelector('.pencil-bar [aria-label="Highlight in Green"]').click()`);
  await evaluate(`document.querySelector('.composer input').focus()`);
  await until(`document.documentElement.dataset.composerFocused === 'true'`);
  await evaluate(`(() => {
    const target = document.elementFromPoint(${strokeCoords.x1}, ${strokeCoords.y1});
    target.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 8, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x1}, clientY: ${strokeCoords.y1}, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 8, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x2}, clientY: ${strokeCoords.y2}, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 8, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x2}, clientY: ${strokeCoords.y2}, bubbles: true }));
  })()`);
  await until(`document.querySelectorAll('.prose-read .m-hl[data-c="green"]').length > 0`);
  assert.equal(await evaluate(`!!document.querySelector('.lens')`), false, "Instant highlight does not interrupt with Lens popup");
  assert.equal(await evaluate(`document.activeElement === document.querySelector('.composer input')`), false, "Composer blurs cleanly after Pencil stroke completes");
  assert.ok(await evaluate(`document.querySelector('[role="status"]').textContent.includes('Add a note')`), "Highlight toast offers 1-tap Add a note");

  // Test 4: Eraser mode removes the highlight and Undo restores it.
  await evaluate(`document.querySelector('.pencil-bar button[aria-label="Erase"]').click()`);
  await evaluate(`(() => {
    const target = document.elementFromPoint(${strokeCoords.x1 + 20}, ${strokeCoords.y1});
    target.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 9, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x1 + 20}, clientY: ${strokeCoords.y1}, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9, pointerType: 'pen', button: 0, clientX: ${strokeCoords.x1 + 20}, clientY: ${strokeCoords.y1}, bubbles: true }));
  })()`);
  await until(`document.querySelectorAll('.prose-read .m-hl[data-c="green"]').length === 0`);
  await evaluate(`Array.from(document.querySelectorAll('[role="status"] button')).find(b => b.textContent.trim() === 'Undo').click()`);
  await until(`document.querySelectorAll('.prose-read .m-hl[data-c="green"]').length > 0`);

  // Test 5: Apple Pencil hover at top edge reveals TopBar in Focus mode.
  await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }))`);
  await until(`document.querySelector('.reader-topbar').classList.contains('-translate-y-full')`);
  await evaluate(`window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'pen', clientX: 500, clientY: 4, bubbles: true }))`);
  await until(`!document.querySelector('.reader-topbar').classList.contains('-translate-y-full')`);

  console.log("PASS: Apple Pencil direct drag select, floating Lens, palm rejection, instant highlight, eraser + undo, Scribble height, and hover top bar.");
} finally {
  ws?.close();
  chrome.kill();
  if (app) {
    app.kill("SIGTERM");
    if (app.exitCode === null) await once(app, "exit");
  }
}
