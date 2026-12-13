"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import styles from "./review.module.css";

const Particles = dynamic(() => import("./Particles"), { ssr: false });

type Review = { name: string; version: string; date: string; status: string; href: string; decision: string };

// Project a twisted strip into the hero. The two opposite edges join after one turn.
function draw(ctx: CanvasRenderingContext2D, time: number, yaw: number, pitch: number) {
  const { sin, cos, PI } = Math;
  const cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch);
  const count = 192;
  const width = 32;
  const phase = 1.0 + time * 0.26;
  const tilt = 0.20 * sin(phase) - 0.52;
  ctx.setTransform(ctx.canvas.width / 600, 0, 0, ctx.canvas.height / 440, 0, 0);
  ctx.clearRect(0, 0, 600, 440);
  ctx.globalCompositeOperation = "lighter";
  const strips: [number, number][][] = [];
  let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity;
  for (let k = 0; k <= width; k++) {
    const row: [number, number][] = [];
    const v = (k / width - 0.5) * 106;
    for (let i = 0; i <= count; i++) {
      const t = (i / count) * 2 * PI;
      const twist = 1.5*t + 0.7*sin(2*t + phase) + phase * 0.52;
      const r = 149 + 24*cos(3*t + phase) + 12*sin(5*t - phase) + v*cos(twist);
      const x = r*cos(t)*1.14;
      const y = r*sin(t)*0.94;
      const z = 54*sin(2*t - phase) + v*sin(twist);
      const rx = x*cy + z*sy;
      const depth = z*cy - x*sy;
      const ry = y*cp - depth*sp;
      const scale = 870 / (870 - depth*cp - y*sp);
      const screenX = scale*(rx*cos(tilt) - ry*sin(tilt));
      const screenY = scale*(rx*sin(tilt) + ry*cos(tilt));
      left = Math.min(left,screenX);
      right = Math.max(right,screenX);
      top = Math.min(top,screenY);
      bottom = Math.max(bottom,screenY);
      row.push([screenX, screenY]);
    }
    strips.push(row);
  }
  // Keep the full loop in frame through each twist.
  const fit = Math.min(1,386/(bottom-top),550/(right-left));
  ctx.translate(300,220);
  ctx.scale(fit,fit);
  ctx.translate(-(left+right)/2,-(bottom+top)/2);
  for (const [k,row] of strips.entries()) {
    ctx.beginPath();
    row.forEach(([x,y]) => ctx.lineTo(x,y));
    if (k > 0) {
      for (let n=count; n>=0; n--) ctx.lineTo(...strips[k-1][n]);
      ctx.fillStyle = "rgba(77,126,226,.40)";
      ctx.fill();
    }
    ctx.beginPath();
    row.forEach(([x,y]) => ctx.lineTo(x,y));
    const edge = k === 0 || k === width;
    ctx.strokeStyle = edge ? "#98bcff" : k % 4 === 0 ? "#80a7f9" : "#456198";
    ctx.lineWidth = edge ? 1.2 : k % 4 === 0 ? 0.72 : 0.34;
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(105,161,255,.23)";
  ctx.lineWidth = .52;
  for (let i=0; i<count; i+=3) {
    ctx.beginPath();
    strips.forEach(row => ctx.lineTo(...row[i]));
    ctx.stroke();
  }
}

export default function ReviewRibbon({ reviews }: { reviews: Review[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState<boolean | null>(null);
  const pose = useRef({ time: 0, rotation: 0, yaw: 0, pitch: 0 });
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => setPaused(reduced.matches);
    preference();
    reduced.addEventListener("change", preference);
    return () => reduced.removeEventListener("change", preference);
  }, []);
  useEffect(() => {
    const surface = canvas.current;
    const ctx = surface?.getContext("2d");
    if (!surface || !ctx || paused === null) return;
    const view = pose.current;
    let frame = 0, last = 0, hoverX = 0, hoverY = 0;
    let visible = false;
    let drag: { id: number; x: number; angle: number } | null = null;
    const paint = () => draw(ctx, view.time, view.yaw, view.pitch);
    const tick = (now: number) => {
      if (now - last >= 32) {
        const dt = Math.min(60, now - last) / 1000;
        const follow = 1 - Math.exp(-dt * 10);
        view.time += dt;
        view.yaw += (view.rotation + hoverX - view.yaw) * follow;
        view.pitch += (hoverY - view.pitch) * follow;
        paint();
        last = now;
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      if (!document.hidden && visible && !paused) frame = requestAnimationFrame(tick);
    };
    // Automatic movement can be paused independently of deliberate rotation.
    const rotate = (angle: number) => {
      view.rotation = Math.max(-Math.PI, Math.min(Math.PI, angle));
      view.yaw = view.rotation;
      view.pitch = hoverX = hoverY = 0;
      surface.setAttribute("aria-valuenow", String(Math.round(view.rotation * 180 / Math.PI)));
      paint();
    };
    const start = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      surface.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, angle: view.yaw };
    };
    const move = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      if (drag && event.pointerId === drag.id) {
        rotate(drag.angle + (event.clientX - drag.x) * Math.PI * 2 / surface.clientWidth);
      } else if (!paused && event.pointerType !== "touch") {
        hoverX = (event.offsetX / surface.clientWidth - .5) * .88;
        hoverY = (.5 - event.offsetY / surface.clientHeight) * .66;
      }
    };
    const leave = () => { hoverX = hoverY = 0; };
    const end = (event: PointerEvent) => {
      if (drag?.id === event.pointerId) drag = null;
      leave();
    };
    const reset = () => rotate(0);
    const onKey = (event: KeyboardEvent) => {
      const delta = Math.PI / 12;
      switch (event.key) {
        case "ArrowRight": case "ArrowUp": rotate(view.rotation + delta); break;
        case "ArrowLeft": case "ArrowDown": rotate(view.rotation - delta); break;
        case "Home": rotate(-Math.PI); break;
        case "End": rotate(Math.PI); break;
        case "Escape": reset(); break;
        default: return;
      }
      event.preventDefault();
    };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    observer.observe(surface);
    document.addEventListener("visibilitychange",sync);
    surface.addEventListener("pointerdown",start);
    surface.addEventListener("pointermove",move);
    surface.addEventListener("pointerleave",leave);
    surface.addEventListener("lostpointercapture",end);
    surface.addEventListener("dblclick",reset);
    surface.addEventListener("keydown",onKey);
    paint();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange",sync);
      surface.removeEventListener("pointerdown",start);
      surface.removeEventListener("pointermove",move);
      surface.removeEventListener("pointerleave",leave);
      surface.removeEventListener("lostpointercapture",end);
      surface.removeEventListener("dblclick",reset);
      surface.removeEventListener("keydown",onKey);
    };
  },[paused]);
  const review = reviews[index] || reviews[0];
  return <div className={styles.signal}>
    <div className={styles.visual}>
      <div className={styles.depth} aria-hidden="true">
        {paused !== null && <Particles paused={paused} intro={false} particleCount={440}
          particleColors={["#8baeff", "#5a87d7", "#dbe7ff"]} particleBaseSize={40}
          speed={0.055} pixelRatio={1} particleHoverFactor={1.75} glow={0.22}
          clickBurst={false} opacity={0.68} twinkle={0.15} variation={17} />}
      </div>
      <canvas className={styles.ribbon} width={1200} height={880} ref={canvas} role="slider"
        tabIndex={0} aria-label="Rotate ribbon" aria-valuemin={-180} aria-valuemax={180}
        aria-valuenow={0} aria-describedby="ribbon-help" />
      <span hidden id="ribbon-help">Drag horizontally or use arrow keys. Double-click or press Escape to reset.</span>
      <span className={styles.dragHint} aria-hidden="true">↔ Drag to rotate</span>
      <button className={styles.pause} aria-label={paused ? "Play animation" : "Pause animation"} onClick={() => setPaused(!paused)}>
        {paused ? <Play size={14} /> : <Pause size={14} />}
      </button>
    </div>
    {review ? <div className={styles.summary}>
      <div aria-live="polite">
        <a href={review.href}>{review.name} <span>v{review.version}</span> <ArrowUpRight size={15} /></a>
        <p><b data-decision={review.decision}>{review.status}</b> {review.date && <time dateTime={review.date}>Checked {review.date}</time>}</p>
      </div>
      {reviews.length > 1 && <div className={styles.controls}>
        <button aria-label="Previous report" onClick={() => setIndex((index + reviews.length - 1) % reviews.length)}><ChevronLeft size={18}/></button>
        <button aria-label="Next report" onClick={() => setIndex((index + 1) % reviews.length)}><ChevronRight size={18}/></button>
      </div>}
    </div> : <a className={styles.summary} href="/registry">Browse the registry <ArrowUpRight /></a>}
  </div>;
}
