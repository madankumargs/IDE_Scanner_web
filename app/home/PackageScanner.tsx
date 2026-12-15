"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { drawScanner } from "./scannerScene";
import styles from "./review.module.css";

const Particles = dynamic(() => import("./Particles"), { ssr: false });

type Review = { name: string; version: string; date: string; status: string; href: string; decision: string };

export default function PackageScanner({ reviews }: { reviews: Review[] }) {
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
    const paint = () => drawScanner(ctx, view.time, view.yaw, view.pitch, reviews[index]?.decision);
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
        hoverX = (event.offsetX / surface.clientWidth - .5) * .28;
        hoverY = (.5 - event.offsetY / surface.clientHeight) * .24;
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
  },[paused,index,reviews]);
  const review = reviews[index] || reviews[0];
  return <div className={styles.signal}>
    <div className={styles.visual}>
      <div className={styles.depth} aria-hidden="true">
        {paused !== null && <Particles paused={paused} intro={false} particleCount={146}
          particleColors={["#8baeff", "#5a87d7", "#dbe7ff"]} particleBaseSize={40}
          speed={0.055} pixelRatio={1} particleHoverFactor={1.75} glow={0.22}
          clickBurst={false} opacity={0.42} twinkle={0.15} variation={17} />}
      </div>
      <canvas className={styles.scanner} width={1280} height={916} ref={canvas} role="slider"
        tabIndex={0} aria-label="Rotate scanner" aria-valuemin={-180} aria-valuemax={180}
        aria-valuenow={0} aria-describedby="scanner-help" />
      <span hidden id="scanner-help">Drag horizontally or use arrow keys. Double-click or press Escape to reset.</span>
      <span className={styles.dragHint} aria-hidden="true">Drag to rotate</span>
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
