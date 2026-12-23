import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const output = resolve("artifacts/multi-scanning");
const name = process.argv.includes("--verification") ? "verification" : "launch";
const fps = 24;
const duration = 28;
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH,
  args: ["--disable-crashpad", "--disable-crash-reporter", "--noerrdialogs"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(pathToFileURL(resolve("docs/multi-scanning", name + ".html")).href);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, image => image.decode()));
    document.getAnimations().forEach(animation => animation.pause());
  });
  const encoder = spawn(process.env.FFMPEG_PATH || "ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(fps),
    "-vcodec", "mjpeg", "-i", "pipe:0", "-an", "-c:v", "libx264", "-threads", "3",
    "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "16", "-movflags", "+faststart",
    resolve(output, "multi-scanning-" + name + ".mp4"),
  ], { stdio: ["pipe", "ignore", "inherit"] });
  await once(encoder, "spawn");
  const done = once(encoder, "close");
  const cdp = await page.context().newCDPSession(page);
  try {
    for (let frame = 0; frame < fps * duration; frame++) {
      // Drive animation time explicitly so slow screenshot captures cannot shorten a scene.
      await page.evaluate(ms => {
        for (const animation of document.getAnimations()) animation.currentTime = ms;
      }, 1000 * frame / fps);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 97, optimizeForSpeed: true });
      if (!encoder.stdin.write(Buffer.from(data, "base64"))) await once(encoder.stdin, "drain");
      if (frame % (4 * fps) === 0) console.log("Rendered frame", frame);
    }
  } finally {
    encoder.stdin.end();
  }
  const [status] = await done;
  if (status !== 0) throw new Error("FFmpeg failed with status " + status);
  console.log("Rendered", fps * duration, "frames at", fps, "fps");
} finally {
  await browser.close();
}
