import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expandWindowDown,
  expandWindowUp,
  initialWindow,
  isWindowedBook,
  LONG_BOOK_THRESHOLD,
  MAX_WINDOW,
  recenterWindow,
  WINDOW_AFTER,
  WINDOW_BEFORE,
  WINDOW_STEP,
} from "../lib/windowing.ts";

// 1. Unit tests for bidirectional block windowing.
assert.equal(isWindowedBook(100), false);
assert.equal(isWindowedBook(LONG_BOOK_THRESHOLD), false);
assert.equal(isWindowedBook(LONG_BOOK_THRESHOLD + 1), true);
assert.deepEqual(initialWindow(120, 50), { start: 0, end: 120 });

const w0 = initialWindow(5000, 0);
assert.equal(w0.start, 0);
assert.equal(w0.end, WINDOW_BEFORE + WINDOW_AFTER);

const wMid = recenterWindow(5000, 3000);
assert.equal(wMid.start, 3000 - WINDOW_BEFORE);
assert.equal(wMid.end, 3000 + WINDOW_AFTER);

let w = w0;
for (let i = 0; i < 10; i++) w = expandWindowDown(w, 5000);
assert.ok(w.end - w.start <= MAX_WINDOW, "Downward expansion enforces MAX_WINDOW cap");
assert.ok(w.start > 0, "Trims distant top blocks once past MAX_WINDOW");

const wUp = expandWindowUp(wMid, 5000);
assert.equal(wUp.start, wMid.start - WINDOW_STEP);
assert.equal(wUp.end, wMid.end);

// 2. Headless Chromium E2E test with a synthetic 5,000-block thick book.
const portNum = 3108;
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

const profile = await mkdtemp(join(tmpdir(), "gloss-thick-"));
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

  await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 820, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: baseUrl + "/robots.txt" });
  await until(`document.readyState === 'complete'`);

  // Seed a 5,000-block thick book directly into IndexedDB + library shard.
  await evaluate(`new Promise((resolve, reject) => {
    const blocks = [];
    const toc = [];
    for (let i = 0; i < 5000; i++) {
      if (i % 100 === 0) {
        const ch = (i / 100) + 1;
        const id = 'b' + i;
        blocks.push({ id, type: 'h2', runs: [{ text: 'Chapter ' + ch }] });
        toc.push({ id, title: 'Chapter ' + ch, level: 1 });
      } else {
        blocks.push({ id: 'b' + i, type: 'p', runs: [{ text: 'Paragraph ' + i + ' of a very thick book with detailed prose to test on-demand rendering speed.' }] });
      }
    }
    const article = { id: 'thick-book-test', title: 'A Very Thick Volume', author: 'Test Author', origin: 'file', blocks, toc, addedAt: Date.now() };
    localStorage.setItem('gloss:v2:library', JSON.stringify([{ id: 'thick-book-test', title: article.title, author: article.author, words: 250000, origin: 'file', addedAt: article.addedAt }]));
    const req = indexedDB.open('gloss', 2);
    req.onupgradeneeded = () => {
      for (const s of ['docs', 'files']) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => {
      const tx = req.result.transaction('docs', 'readwrite');
      tx.objectStore('docs').put(article, 'thick-book-test');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  })`);

  const t0 = Date.now();
  await send("Page.navigate", { url: baseUrl + "/read/thick-book-test" });
  await until(`document.querySelectorAll('.prose-read [data-block]').length >= 100`);
  const elapsed = Date.now() - t0;

  const initialCount = await evaluate(`document.querySelectorAll('.prose-read [data-block]').length`);
  assert.ok(initialCount <= 260, `Should mount only initial window, not all 5000 blocks (got ${initialCount})`);
  assert.ok(elapsed < 6000, `Thick book opened quickly (${elapsed}ms)`);

  // Jump via Contents to Chapter 45 (block b4400) -> window recenters and renders b4400 immediately.
  await evaluate(`document.querySelector('button[aria-label="Contents"]').click()`);
  await until(`!!document.querySelector('input[aria-label="Search sections"]')`);
  await evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('nav[aria-label="Book contents"] button')).find(b => b.textContent === 'Chapter 45');
    btn.click();
  })()`);
  await until(`!!document.querySelector('[data-block="b4400"]')`);
  const midCount = await evaluate(`document.querySelectorAll('.prose-read [data-block]').length`);
  assert.ok(midCount <= 300, `Recentered window stays lean (got ${midCount})`);

  // Load earlier blocks via the top sentinel button.
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Load earlier')).click()`);
  await until(`!!document.querySelector('[data-block="b4300"]')`);

  // Jump back to start -> header returns cleanly.
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Jump to the start')).click()`);
  await until(`!!document.querySelector('[data-block="b0"]')`);

  console.log(`PASS: 5,000-block thick book opened in ${elapsed}ms with ${initialCount} mounted blocks, instant TOC jump to b4400, and bidirectional chunk loading.`);
} finally {
  ws?.close();
  chrome.kill();
  if (app) {
    app.kill("SIGTERM");
    if (app.exitCode === null) await once(app, "exit");
  }
}
