"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import styles from "./review.module.css";

type Review = { name: string; version: string; date: string; status: string; href: string; decision: string };

// Project a twisted strip into the hero. The two opposite edges join after one turn.
function draw(ctx: CanvasRenderingContext2D, time: number) {
  const { sin, cos, PI } = Math;
  const count = 192;
  const width = 32;
  const phase = 1.0 + time * 0.26;
  const tilt = 0.20 * sin(phase) - 0.52;
  ctx.setTransform(ctx.canvas.width / 600, 0, 0, ctx.canvas.height / 440, 0, 0);
  ctx.clearRect(0, 0, 600, 440);
  ctx.globalCompositeOperation = "lighter";
  const strips: [number, number][][] = [];
  let top = Infinity, bottom = -Infinity;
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
      const scale = 870 / (870 - z);
      const screenY = scale*(x*sin(tilt) + y*cos(tilt));
      top = Math.min(top,screenY);
      bottom = Math.max(bottom,screenY);
      row.push([300 + scale*(x*cos(tilt) - y*sin(tilt)), screenY]);
    }
    strips.push(row);
  }
  // Keep the full loop in frame through each twist.
  const fit = Math.min(1,386/(bottom-top));
  ctx.translate(300,220);
  ctx.scale(fit,fit);
  ctx.translate(-300,-(bottom+top)/2);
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
  const time = useRef(0);
  useEffect(() => {
    const surface = canvas.current;
    const ctx = surface?.getContext("2d");
    if (!surface || !ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => setPaused(reduced.matches);
    if (paused === null) preference();
    reduced.addEventListener("change", preference);
    let frame = 0;
    let last = 0;
    let visible = false;
    const tick = (now: number) => {
      if (now-last >= 1000/30) {
        time.current += Math.min(60,now-last)/1000;
        draw(ctx,time.current);
        last = now;
      }
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      if (!document.hidden && visible && paused === false) frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    observer.observe(surface);
    document.addEventListener("visibilitychange",sync);
    draw(ctx,time.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      reduced.removeEventListener("change",preference);
      document.removeEventListener("visibilitychange",sync);
    };
  },[paused]);
  const review = reviews[index] || reviews[0];
  return <div className={styles.signal}>
    <div className={styles.visual}>
      <canvas width={1200} height={880} ref={canvas} aria-hidden="true" />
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
