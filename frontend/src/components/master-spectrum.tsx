"use client";

import { useEffect, useRef } from "react";
import type { AudioEngine } from "@/lib/audio-engine";

export function MasterSpectrum({ engine, active }: { engine: AudioEngine; active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    let frame = 0;
    let previous = 0;
    const drawIdle = (): void => {
      const ratio = Math.max(1, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.floor(canvas.clientWidth * ratio));
      const height = Math.max(1, Math.floor(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.clearRect(0, 0, width, height);
      context.strokeStyle = "rgba(145,151,190,.28)";
      context.lineWidth = ratio;
      context.beginPath();
      context.moveTo(0, height * .78);
      context.lineTo(width, height * .78);
      context.stroke();
    };

    drawIdle();
    if (!active) return () => { if (frame) cancelAnimationFrame(frame); };

    const render = (time: number): void => {
      if (time - previous >= 36) {
        previous = time;
        const ratio = Math.max(1, window.devicePixelRatio || 1);
        const width = Math.max(1, Math.floor(canvas.clientWidth * ratio));
        const height = Math.max(1, Math.floor(canvas.clientHeight * ratio));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        context.clearRect(0, 0, width, height);
        const spectrum = engine.getFft();
        const count = 44;
        const gap = 2.2 * ratio;
        const barWidth = Math.max(1, (width - gap * (count - 1)) / count);
        for (let index = 0; index < count; index += 1) {
          const from = Math.floor((index / count) * spectrum.length);
          const to = Math.max(from + 1, Math.floor(((index + 1) / count) * spectrum.length));
          let sum = 0;
          for (let cursor = from; cursor < to; cursor += 1) {
            const value = spectrum[cursor] ?? -100;
            sum += Number.isFinite(value) ? value : -100;
          }
          const average = sum / Math.max(1, to - from);
          const magnitude = Math.max(0, Math.min(1, (average + 88) / 76));
          const eased = Math.pow(magnitude, .78);
          const barHeight = Math.max(2 * ratio, eased * height * .88);
          const x = index * (barWidth + gap);
          const y = height - barHeight;
          const gradient = context.createLinearGradient(0, y, 0, height);
          gradient.addColorStop(0, `hsla(${195 + (index / count) * 105},100%,76%,.96)`);
          gradient.addColorStop(1, `hsla(${216 + (index / count) * 86},100%,58%,.62)`);
          context.fillStyle = gradient;
          context.shadowBlur = 7 * ratio;
          context.shadowColor = `hsla(${210 + (index / count) * 90},100%,66%,.48)`;
          context.beginPath();
          const radius = Math.min(barWidth / 2, 3 * ratio);
          context.roundRect(x, y, barWidth, barHeight, radius);
          context.fill();
        }
        context.shadowBlur = 0;
      }
      frame = requestAnimationFrame(render);
    };

    frame = requestAnimationFrame(render);
    return () => { if (frame) cancelAnimationFrame(frame); };
  }, [engine, active]);

  return (
    <div className={`sw-master-spectrum ${active ? "active" : ""}`} aria-label="Live master audio spectrum">
      <span>MASTER SPECTRUM</span>
      <canvas ref={canvasRef} role="img" aria-label={active ? "Live audio frequency spectrum" : "Spectrum idle"}/>
    </div>
  );
}
