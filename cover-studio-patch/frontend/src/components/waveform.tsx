"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { getCachedPeaks } from "@/lib/audio-engine";

const peakCache = new Map<string, number[]>();

export function Waveform({ assetId, color = "#f59e0b" }: { assetId: string; color?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<number[]>(() => peakCache.get(assetId) ?? getCachedPeaks(assetId) ?? []);

  useEffect(() => {
    let alive = true;
    const cached = peakCache.get(assetId) ?? getCachedPeaks(assetId);
    if (cached?.length) {
      peakCache.set(assetId, cached);
      setPeaks(cached);
      return () => { alive = false; };
    }
    setPeaks([]);
    void api.waveform(assetId, 1800).then(result => {
      if (!alive) return;
      peakCache.set(assetId, result.peaks);
      setPeaks(result.peaks);
    }).catch(() => {
      // A clip remains playable even when waveform peak extraction is unavailable.
      const decoded = getCachedPeaks(assetId);
      if (alive && decoded?.length) setPeaks(decoded);
    });
    return () => { alive = false; };
  }, [assetId]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = (): void => {
      const context = canvas.getContext("2d");
      if (!context) return;
      const width = canvas.clientWidth || 300;
      const height = canvas.clientHeight || 42;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      if (!peaks.length) {
        context.fillStyle = `${color}35`;
        context.fillRect(0, Math.floor(height / 2) - 1, width, 2);
        return;
      }
      const stride = peaks.length / Math.max(1, Math.ceil(width / 2));
      context.fillStyle = color;
      for (let x = 0; x < width; x += 2) {
        const start = Math.floor((x / 2) * stride);
        const end = Math.max(start + 1, Math.floor((x / 2 + 1) * stride));
        let peak = 0;
        for (let index = start; index < Math.min(peaks.length, end); index += 1) peak = Math.max(peak, peaks[index] ?? 0);
        const h = Math.max(2, Math.min(height * 0.9, peak * height * 0.92));
        context.globalAlpha = 0.32 + Math.min(0.68, peak * 0.7);
        context.fillRect(x, (height - h) / 2, 1.35, h);
      }
      context.globalAlpha = 1;
    };
    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, [assetId, color, peaks]);

  return <canvas ref={ref} className="waveform-canvas" aria-label="Audio waveform" />;
}

export function LiveWaveform({ data }: { data: Uint8Array }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const width = canvas.clientWidth || 300;
    const height = canvas.clientHeight || 34;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.beginPath();
    data.forEach((value, index) => {
      const x = index / Math.max(1, data.length - 1) * width;
      const y = (value / 255) * height;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    });
    context.strokeStyle = "#fb7185";
    context.lineWidth = 1.4;
    context.stroke();
  }, [data]);
  return <canvas ref={ref} className="live-waveform" aria-label="Live recording waveform" />;
}
