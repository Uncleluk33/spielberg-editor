import { spawn, execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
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
    if (message.error) reject(new Error(message.error.message || "cdp error"));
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

async function evaluate(send, sessionId, expression) {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "eval failed");
  return result.result.value;
}

async function waitFor(send, sessionId, expression, label) {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    const value = await evaluate(send, sessionId, expression);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const dir = await mkdtemp(path.join(tmpdir(), "spielberg-phone-"));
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
  "--headless=new", "--disable-gpu", "--no-sandbox",
  "--remote-debugging-port=9222",
  `--user-data-dir=${path.join(dir, "chrome")}`,
  "--window-size=390,844", "about:blank",
], { stdio: "ignore" });

try {
  let version = null;
  for (let i = 0; i < 50 && !version; i++) {
    try { version = await fetch("http://127.0.0.1:9222/json/version").then((res) => res.json()); }
    catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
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
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  }, sessionId);
  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Page.navigate", { url: `${server.url}/?video=phone.mp4` }, sessionId);
  await waitFor(send, sessionId, `document.querySelector("#video").videoWidth > 0 && document.querySelector("#btn-send")`, "player");
  const layout = await evaluate(send, sessionId, `(() => {
    const doc = document.documentElement;
    const play = document.querySelector("#btn-play").getBoundingClientRect();
    const mic = document.querySelector("#btn-mic").getBoundingClientRect();
    return {
      title: document.querySelector("h1").textContent,
      send: document.querySelector("#btn-send").textContent,
      clock: document.querySelector("#timecode").textContent,
      frame: document.querySelector("#frame-label").textContent,
      tools: [...document.querySelectorAll(".toolbar .tool span")].map((n) => n.textContent),
      playHeight: play.height,
      micHeight: mic.height,
      timelineTouch: getComputedStyle(document.querySelector("#timeline-view")).touchAction,
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      lanes: ["caption", "notes", "edits"].map((name) => document.querySelector("#lane-" + name).getAttribute("data-label")),
    };
  })()`);
  if (layout.title !== "Spielberg Editor") throw new Error(layout.title);
  if (layout.send !== "Send to Spielberg") throw new Error(layout.send);
  if (!/\d{2}:\d{2}\.\d{2} \/ \d{2}:\d{2}\.\d{2}/.test(layout.clock)) throw new Error(layout.clock);
  if (!layout.frame.startsWith("frame ")) throw new Error(layout.frame);
  for (const name of ["Trim", "Cut", "Caption", "Notes", "Mic", "Zoom", "More"]) {
    if (!layout.tools.includes(name)) throw new Error(`missing tool ${name}`);
  }
  if (layout.playHeight < 36 || layout.micHeight < 44) throw new Error(JSON.stringify(layout));
  if (layout.timelineTouch !== "none") throw new Error(layout.timelineTouch);
  if (layout.scrollWidth > layout.clientWidth + 1) throw new Error(`overflow ${layout.scrollWidth}`);
  await evaluate(send, sessionId, `document.querySelector("#btn-mic").click()`);
  const voice = await waitFor(send, sessionId, `(() => {
    const sheet = document.querySelector("#tool-sheet");
    const status = document.querySelector("#voice-status");
    if (sheet.hidden) return "";
    if (document.querySelector("#btn-mic").classList.contains("live")) return "listening";
    return status.textContent || "";
  })()`, "voice");
  const voiceOk = /listening|Recording|Transcribing|Microphone permission|Voice input isn't available|No audio captured|Transcription failed/i.test(voice);
  if (!voiceOk) throw new Error(`unexpected voice state: ${voice}`);
  const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
  const screenshot = path.join(outDir, "phone-390x844.png");
  await writeFile(screenshot, Buffer.from(shot.data, "base64"));
  console.log(JSON.stringify({ ok: true, screenshot, layout, voice }, null, 2));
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
