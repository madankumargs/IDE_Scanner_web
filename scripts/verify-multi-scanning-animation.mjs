import { chromium } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const name = process.argv.includes("--verification") ? "verification" : "launch";
const url = pathToFileURL(resolve("artifacts/multi-scanning/multi-scanning-" + name + ".mp4")).href;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH,
  args: ["--disable-crashpad", "--disable-crash-reporter", "--noerrdialogs"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(url);
  const video = page.locator("video");
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  const info = await video.evaluate(v => {
    v.pause();
    return { width: v.videoWidth, height: v.videoHeight, seconds: v.duration };
  });
  console.log(info);
  if (info.width !== 1280 || info.height !== 720 || !(Math.abs(info.seconds - 28) < 0.05)) {
    throw new Error("Expected a 28 second HD video");
  }
  const frames = new Set();
  const times = name === "verification" ? [2, 7, 12, 18, 26.5] : [2, 6, 12, 18, 23, 26.5];
  for (const time of times) {
    await video.evaluate(async (v, t) => {
      v.controls = false;
      await new Promise(resolve => {
        v.addEventListener("seeked", resolve, { once: true });
        v.currentTime = t;
      });
    }, time);
    frames.add((await video.screenshot()).toString("base64"));
  }
  if (frames.size !== times.length) throw new Error("Expected a different frame for each scene");
  const decoded = await video.evaluate(async v => {
    const start = v.getVideoPlaybackQuality().totalVideoFrames;
    v.muted = true;
    await v.play();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Playback stalled")), 10000);
      v.addEventListener("ended", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    return v.getVideoPlaybackQuality().totalVideoFrames - start;
  });
  if (decoded < 24) throw new Error("Playback advanced too few frames");
  console.log(frames.size, "distinct scenes, playback reached the end.", decoded, "frames decoded in last 1.5s");
} finally {
  await browser.close();
}
