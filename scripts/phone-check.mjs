import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { uploadVideoFile } from "../lib/blob-upload.js";
import { startServer } from "./dev-server.mjs";

const exec = promisify(execFile);
const outDir = process.argv[2] || "/tmp";

function cdp(ws) {
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(`${message.error.message || "cdp error"} ${JSON.stringify(message.error)}`));
    else resolve(message.result);
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const messageId = ++id;
    pending.set(messageId, { resolve, reject });
    const payload = { id: messageId, method, params };
    if (sessionId) payload.sessionId = sessionId;
    ws.send(JSON.stringify(payload));
  });
}

async function waitFor(send, sessionId, expression, label) {
  const started = Date.now();
  let last = "";
  while (Date.now() - started < 15000) {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId);
    if (result.exceptionDetails) {
      last = JSON.stringify(result.exceptionDetails);
    } else if (result.result && result.result.value) {
      return result.result.value;
    } else {
      last = JSON.stringify(result.result);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}: ${last}`);
}

async function evaluate(send, sessionId, expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  }, sessionId);
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || JSON.stringify(result.exceptionDetails));
  }
  return result.result.value;
}

async function box(send, sessionId, selector) {
  const value = await evaluate(send, sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  })()`);
  if (!value) throw new Error(`Missing ${selector}`);
  return value;
}

async function click(send, sessionId, selector) {
  await evaluate(send, sessionId, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center", inline: "center" })`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const rect = await box(send, sessionId, selector);
  const x = Math.min(Math.max(rect.x + Math.min(rect.width / 2, 20), 1), 389);
  const y = Math.min(Math.max(rect.y + rect.height / 2, 1), 843);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, sessionId);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, sessionId);
  return { x, y, rect };
}

async function typeInto(send, sessionId, selector, text) {
  await click(send, sessionId, selector);
  await evaluate(send, sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.focus();
    el.value = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  for (const char of text) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", text: char, key: char }, sessionId);
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: char }, sessionId);
  }
}

const dir = await mkdtemp(path.join(tmpdir(), "frame-review-phone-"));
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.EDITOR_PASSCODE;
const server = await startServer({ localDir: dir, host: "127.0.0.1" });
const videoPath = path.join(dir, "phone.mp4");
await exec("ffmpeg", [
  "-y", "-f", "lavfi", "-i", "testsrc=size=720x1280:rate=30:duration=2",
  "-pix_fmt", "yuv420p", "-movflags", "+faststart", videoPath,
], { timeout: 20000 });
await uploadVideoFile({
  file: await readFile(videoPath),
  filename: "phone.mp4",
  contentType: "video/mp4",
  handleUploadUrl: `${server.url}/api/upload`,
});

const chrome = spawn("google-chrome", [
  "--headless=new",
  "--disable-gpu",
  "--no-sandbox",
  "--remote-debugging-port=9222",
  `--user-data-dir=${path.join(dir, "chrome")}`,
  "--window-size=390,844",
  "about:blank",
], { stdio: "ignore" });

try {
  let version = null;
  for (let i = 0; i < 50; i++) {
    try {
      version = await fetch("http://127.0.0.1:9222/json/version").then((res) => res.json());
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!version) throw new Error("Chrome did not open a debugging port");
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  const send = cdp(ws);
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  }, sessionId);
  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Page.navigate", { url: `${server.url}/?video=phone.mp4` }, sessionId);
  await waitFor(send, sessionId, `document.querySelector("#video-select option") && document.querySelector("#video").videoWidth > 0`, "video");
  const layout = await evaluate(send, sessionId, `(() => {
    const canvas = document.querySelector("#overlay");
    const play = document.querySelector("#btn-play");
    const next = document.querySelector("#btn-next");
    const action = document.querySelector("#action");
    const tool = document.querySelector("[data-tool='box']");
    const doc = document.documentElement;
    return {
      touchAction: getComputedStyle(canvas).touchAction,
      playHeight: play.getBoundingClientRect().height,
      nextHeight: next.getBoundingClientRect().height,
      actionHeight: action.getBoundingClientRect().height,
      toolHeight: tool.getBoundingClientRect().height,
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      timecode: document.querySelector("#timecode").textContent,
      serviceWorker: "serviceWorker" in navigator,
      videoWidth: document.querySelector("#video").videoWidth,
      videoHeight: document.querySelector("#video").videoHeight,
    };
  })()`);
  if (layout.touchAction !== "none") throw new Error(`canvas touch-action is ${layout.touchAction}`);
  for (const [name, height] of [["play", layout.playHeight], ["next", layout.nextHeight], ["action", layout.actionHeight], ["tool", layout.toolHeight]]) {
    if (height < 44) throw new Error(`${name} tap target is ${height}px`);
  }
  if (layout.scrollWidth > layout.clientWidth + 1) {
    throw new Error(`horizontal overflow ${layout.scrollWidth} > ${layout.clientWidth}`);
  }
  if (!layout.timecode.includes("frame")) throw new Error(`timecode missing frame: ${layout.timecode}`);
  const workerState = await evaluate(send, sessionId, `navigator.serviceWorker.controller ? "controlled" : "none"`);
  if (workerState !== "none") throw new Error(`service worker is controlling the page: ${workerState}`);
  await evaluate(send, sessionId, "window.scrollTo(0, 0)");
  const topShot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
  await writeFile(path.join(outDir, "phone-390x844.png"), Buffer.from(topShot.data, "base64"));

  const beforeScroll = await evaluate(send, sessionId, "window.scrollY");
  const canvasBox = await box(send, sessionId, "#overlay");
  const x = canvasBox.x + canvasBox.width * 0.45;
  const y = canvasBox.y + canvasBox.height * 0.4;
  await send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 1 }],
  }, sessionId);
  await send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: x + 8, y: y + 12, id: 1 }],
  }, sessionId);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sessionId);
  const afterTouch = await evaluate(send, sessionId, `({
    scroll: window.scrollY,
    region: document.querySelector("#region-status").textContent
  })`);
  if (afterTouch.scroll !== beforeScroll) throw new Error(`page scrolled while drawing (${beforeScroll} -> ${afterTouch.scroll})`);
  if (!afterTouch.region.startsWith("Region: point")) {
    await click(send, sessionId, "#overlay");
  }
  const region = await evaluate(send, sessionId, `document.querySelector("#region-status").textContent`);
  if (!region.startsWith("Region: point")) throw new Error(`region not set: ${region}`);

  await evaluate(send, sessionId, `(() => {
    const select = document.querySelector("#action");
    select.value = "caption";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await waitFor(send, sessionId, `document.querySelector("#p-text")`, "caption field");
  await typeInto(send, sessionId, "#p-text", "Phone caption");
  await typeInto(send, sessionId, "#p-duration", "1.5");
  await click(send, sessionId, "#btn-save");
  const saveState = await evaluate(send, sessionId, `new Promise((resolve) => setTimeout(() => resolve({
    errors: document.querySelector("#errors").innerText,
    text: (document.querySelector("#p-text") || {}).value || "",
    duration: (document.querySelector("#p-duration") || {}).value || "",
    action: document.querySelector("#action").value,
    region: document.querySelector("#region-status").textContent,
    list: document.querySelector("#instruction-list").innerText,
    upload: document.querySelector("#upload-status").textContent
  }), 800))`);
  if (!saveState.list || saveState.list.includes("None yet")) {
    throw new Error(`Save did not stick: ${JSON.stringify(saveState)}`);
  }
  await waitFor(send, sessionId, `document.querySelector("#instruction-list .item")`, "saved instruction");
  const saved = await evaluate(send, sessionId, `(() => {
    const item = document.querySelector("#instruction-list .item");
    const img = item.querySelector("img");
    return {
      text: item.innerText,
      thumb: img ? img.getAttribute("src") : "",
      timecode: document.querySelector("#timecode").textContent,
      errors: document.querySelector("#errors").textContent
    };
  })()`);
  if (!saved.text.includes("Phone caption")) throw new Error(`list text: ${saved.text}`);
  if (saved.errors) throw new Error(`errors showing: ${saved.errors}`);
  const sought = await evaluate(send, sessionId, `new Promise((resolve) => {
    const video = document.querySelector("#video");
    video.addEventListener("seeked", () => resolve(video.currentTime), { once: true });
    video.currentTime = 1.0;
    setTimeout(() => resolve(video.currentTime), 2000);
  })`);
  if (!(sought > 0.5)) throw new Error(`seek failed, time=${sought}`);

  const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
  const screenshot = path.join(outDir, "phone-390x844-saved.png");
  await writeFile(screenshot, Buffer.from(shot.data, "base64"));
  await click(send, sessionId, "[data-delete]");
  await waitFor(send, sessionId, `document.querySelector("#instruction-list .empty")`, "empty list");
  console.log(JSON.stringify({ ok: true, screenshot, layout, region, saved, sought }, null, 2));
  ws.close();
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
} finally {
  chrome.kill("SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 300));
  await server.close();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
