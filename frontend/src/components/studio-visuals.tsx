"use client";

import { useEffect, useRef } from "react";
import { motion, useMotionValue, useSpring } from "framer-motion";
import type { MidiData, Project, Raga } from "@/lib/types";
import type { AudioEngine } from "@/lib/audio-engine";

const SWARAS = ["Sa", "re", "Re", "ga", "Ga", "Ma", "Ma+", "Pa", "dha", "Dha", "ni", "Ni"];

export function RagaMandala({ raga, midi, playing }: { raga?: Raga; midi?: MidiData | null; playing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef(0);
  const startRef = useRef(0);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const lowMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory !== undefined &&
      ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
    const frameLimit = reduced ? 1 : lowMemory ? 24 : 60;
    const swaraNames = SWARAS;
    const draw = (timestamp: number): void => {
      if (frameLimit > 1 && timestamp - startRef.current < 1000 / frameLimit) {
        frameRef.current = requestAnimationFrame(draw);
        return;
      }
      startRef.current = timestamp;
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const width = rect.width;
      const height = rect.height;
      const centerX = width / 2;
      const centerY = height / 2;
      const radius = Math.min(width, height) * 0.35;
      context.clearRect(0, 0, width, height);
      const pulse = playing && !reduced ? 1 + Math.sin(timestamp / 430) * 0.035 : 1;
      for (let ring = 0; ring < 4; ring += 1) {
        context.beginPath();
        context.arc(centerX, centerY, radius * (0.55 + ring * 0.16) * pulse, 0, Math.PI * 2);
        context.strokeStyle = `rgba(245,158,11,${0.07 + ring * 0.025})`;
        context.lineWidth = 1;
        context.stroke();
      }
      const vadiIndex = Math.max(0, swaraNames.indexOf(raga?.vadi ?? "Sa"));
      const samvadiIndex = Math.max(0, swaraNames.indexOf(raga?.samvadi ?? "Pa"));
      swaraNames.forEach((name, index) => {
        const angle = (index / 12) * Math.PI * 2 - Math.PI / 2;
        const x = centerX + Math.cos(angle) * radius;
        const y = centerY + Math.sin(angle) * radius;
        const active = index === vadiIndex || index === samvadiIndex;
        context.beginPath();
        context.arc(x, y, active ? 5.5 : 3.1, 0, Math.PI * 2);
        context.fillStyle = index === vadiIndex ? "#fbbf24" : active ? "#fb923c" : "rgba(203,190,166,.42)";
        context.shadowBlur = active && playing ? 16 : 0;
        context.shadowColor = "#f59e0b";
        context.fill();
        context.shadowBlur = 0;
        context.font = `${active ? 11 : 9}px Inter, sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillStyle = active ? "#f5deb0" : "#777481";
        context.fillText(name, centerX + Math.cos(angle) * (radius + 16), centerY + Math.sin(angle) * (radius + 16));
      });
      // Real selected-clip bend points are shown as curved pitch paths around the mandala.
      for (const note of midi?.notes ?? []) {
        if (!note.bends.length) continue;
        context.beginPath();
        const path = [{ time: 0, semitones: 0 }, ...note.bends];
        path.forEach((bend, index) => {
          const angle = (note.pitch % 12) / 12 * Math.PI * 2 - Math.PI / 2 + bend.semitones * 0.045;
          const distance = radius * (0.42 + (bend.time / Math.max(note.end - note.start, 0.01)) * 0.18);
          const x = centerX + Math.cos(angle) * distance;
          const y = centerY + Math.sin(angle) * distance;
          if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
        });
        context.strokeStyle = "rgba(251,146,60,.58)";
        context.lineWidth = 1.5;
        context.stroke();
      }
      context.beginPath();
      context.arc(centerX, centerY, 11, 0, Math.PI * 2);
      context.fillStyle = "rgba(245,158,11,.12)";
      context.fill();
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.font = "600 8px 'JetBrains Mono', monospace";
      context.fillStyle = "#fbbf24";
      context.fillText("SA", centerX, centerY);
      if (frameLimit > 1) frameRef.current = requestAnimationFrame(draw);
    };
    frameRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frameRef.current);
  }, [raga, midi, playing]);
  return <canvas ref={canvasRef} className="mandala-canvas" aria-label="Twelve-swara raga mandala with vadi, samvadi and Meend arcs" />;
}

export function FftHeader({ engine, playing }: { engine: AudioEngine; playing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, rect.width, rect.height);
      const values = engine.getFft();
      if (playing && values.length) {
        const bars = Math.min(64, values.length);
        for (let index = 0; index < bars; index += 1) {
          const magnitude = Math.max(0, Math.min(1, (values[index] + 100) / 100));
          const barHeight = magnitude * rect.height;
          const x = index / bars * rect.width;
          context.fillStyle = `rgba(245,158,11,${0.12 + magnitude * 0.55})`;
          context.fillRect(x, rect.height - barHeight, Math.max(1, rect.width / bars - 1), barHeight);
        }
      }
      if (!reduced) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [engine, playing]);
  return <canvas ref={canvasRef} className="fft-header" aria-hidden="true" />;
}

export function RotaryKnob({ label, value, min, max, onChange, suffix = "" }: {
  label: string; value: number; min: number; max: number; suffix?: string; onChange: (value: number) => void;
}) {
  const y = useMotionValue(0);
  const springY = useSpring(y, { stiffness: 450, damping: 35, mass: 0.35 });
  const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const angle = -135 + normalized * 270;
  return <div className="flex min-w-0 flex-col items-center gap-1.5 select-none">
    <motion.div drag="y" dragConstraints={{ top: -46, bottom: 46 }} dragElastic={0.05} style={{ y: springY }}
      onDrag={(_, info) => onChange(Math.max(min, Math.min(max, value - info.delta.y * (max - min) / 110)))}
      className="knob-touch relative h-12 w-12 cursor-ns-resize rounded-full border border-white/10 bg-[radial-gradient(circle_at_35%_28%,#34313a,#17161d_64%,#08080b)] shadow-[inset_0_2px_5px_rgba(255,255,255,.1),0_8px_15px_rgba(0,0,0,.4)]">
      <svg viewBox="0 0 48 48" className="absolute inset-0 h-full w-full" aria-hidden="true">
        <path d="M 9 34 A 18 18 0 1 1 39 34" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="2" strokeLinecap="round" />
        <path d="M 9 34 A 18 18 0 1 1 39 34" fill="none" stroke="#f59e0b" strokeWidth="2.4" strokeLinecap="round" strokeDasharray={`${normalized * 85} 100`} />
        <g transform={`rotate(${angle} 24 24)`}><path d="M24 7 L24 13" stroke="#fef3c7" strokeWidth="2.5" strokeLinecap="round" /></g>
      </svg>
    </motion.div>
    <span className="text-[9px] uppercase tracking-wider text-zinc-500">{label}</span>
    <span className="font-mono text-[10px] text-zinc-300">{value.toFixed(1)}{suffix}</span>
  </div>;
}

export function SpringFader({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange: (value: number) => void;
}) {
  const travel = 76;
  const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const position = useMotionValue((1 - normalized) * travel);
  const springPosition = useSpring(position, { stiffness: 520, damping: 34, mass: 0.28 });
  const dragOrigin = useRef(position.get());
  useEffect(() => { position.set((1 - normalized) * travel); }, [normalized, position]);
  const setPosition = (next: number): void => {
    const bounded = Math.max(0, Math.min(travel, next));
    position.set(bounded);
    onChange(max - (bounded / travel) * (max - min));
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 3 : 0.5;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") { event.preventDefault(); onChange(Math.min(max, value + step)); }
    else if (event.key === "ArrowDown" || event.key === "ArrowLeft") { event.preventDefault(); onChange(Math.max(min, value - step)); }
    else if (event.key === "Home") { event.preventDefault(); onChange(min); }
    else if (event.key === "End") { event.preventDefault(); onChange(max); }
  };
  return <div className="spring-fader-wrap">
    <div className="spring-fader-track" aria-hidden="true"><span />
      <motion.div className="spring-fader-thumb" drag="y" dragConstraints={{ top: 0, bottom: travel }}
        dragElastic={0} dragMomentum={false} style={{ y: springPosition }}
        onDragStart={() => { dragOrigin.current = position.get(); }}
        onDrag={(_, info) => setPosition(dragOrigin.current + info.offset.y)}
        role="slider" aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Number(value.toFixed(1))}
        tabIndex={0} onKeyDown={onKeyDown} />
    </div>
    <span className="spring-fader-label">{value.toFixed(1)} dB</span>
  </div>;
}

export function FractureAnimation({ active, stage }: { active: boolean; stage: string }) {
  if (!active) return null;
  return <div className="fracture-overlay" role="status" aria-live="polite">
    <div className="fracture-card">
      <div className="eyebrow text-amber-300">Cover processing</div>
      <div className="fracture-source"><span /> <span /> <span /> <span /> <span /></div>
      <div className="fracture-ribbons">
        <div className="ribbon ribbon-vocal" /><div className="ribbon ribbon-melodic" />
        <div className="ribbon ribbon-drum" /><div className="ribbon ribbon-bass" />
      </div>
      <div className="mt-3 text-[12px] font-medium text-zinc-200">{stage.replaceAll("_", " ")}</div>
      <div className="mt-1 text-[10px] text-zinc-500">Separating aligned stems on the server</div>
    </div>
  </div>;
}
