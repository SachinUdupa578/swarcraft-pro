"use client";

import * as Tone from "tone";
import type { Clip, Effect, Project, Track } from "@/lib/types";
import { API_BASE } from "@/lib/types";

interface CachedAudio {
  buffer: AudioBuffer;
  peaks: number[];
  bytes: number;
}
interface GraphNodes {
  input: Tone.Gain;
  output: Tone.Panner;
  meter: Tone.Meter;
  players: Tone.Player[];
  reverbs: Tone.Reverb[];
  nodes: Tone.ToneAudioNode[];
}

const decodedAudio = new Map<string, CachedAudio>();
const pendingDecode = new Map<string, Promise<AudioBuffer>>();
let decodedBytes = 0;

export function decodedAudioBytes(): number { return decodedBytes; }
export function audioMemoryWarning(): boolean { return decodedBytes > 1024 ** 3; }
export function getCachedPeaks(assetId: string): number[] | undefined { return decodedAudio.get(assetId)?.peaks; }

function computePeaks(buffer: AudioBuffer, buckets = 1400): number[] {
  const channel = buffer.getChannelData(0);
  const stride = Math.max(1, Math.floor(channel.length / buckets));
  const peaks: number[] = [];
  for (let start = 0; start < channel.length; start += stride) {
    let peak = 0;
    for (let index = start; index < Math.min(channel.length, start + stride); index += 1) peak = Math.max(peak, Math.abs(channel[index]));
    peaks.push(peak);
  }
  return peaks;
}

export async function loadAudioAsset(assetId: string): Promise<AudioBuffer> {
  const cached = decodedAudio.get(assetId);
  if (cached) return cached.buffer;
  const pending = pendingDecode.get(assetId);
  if (pending) return pending;

  const task = (async (): Promise<AudioBuffer> => {
    const response = await fetch(`${API_BASE}/api/assets/${encodeURIComponent(assetId)}`);
    if (!response.ok) throw new Error(`Audio asset could not be loaded (${response.status})`);
    const bytes = await response.arrayBuffer();
    // Tone's rawContext can be wrapped or subclassed (and the realm-specific
    // instanceof AudioContext test is not reliable). The Web Audio contract is
    // the presence of decodeAudioData on BaseAudioContext.
    const rawContext = Tone.getContext().rawContext as BaseAudioContext;
    if (!rawContext || typeof rawContext.decodeAudioData !== "function") {
      throw new Error("The active browser audio context does not support decodeAudioData");
    }
    let buffer: AudioBuffer;
    try {
      buffer = await rawContext.decodeAudioData(bytes.slice(0));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Audio asset ${assetId} could not be decoded by the browser: ${detail}`);
    }
    const count = buffer.length * buffer.numberOfChannels * 4;
    decodedBytes += count;
    decodedAudio.set(assetId, { buffer, peaks: computePeaks(buffer), bytes: count });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("swarcraft:audio-cache", { detail: { assetId, decodedBytes } }));
    }
    return buffer;
  })();

  pendingDecode.set(assetId, task);
  try { return await task; }
  finally { pendingDecode.delete(assetId); }
}

export function releaseAudioAsset(assetId: string): void {
  const cached = decodedAudio.get(assetId);
  if (cached) decodedBytes = Math.max(0, decodedBytes - cached.bytes);
  decodedAudio.delete(assetId);
  pendingDecode.delete(assetId);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("swarcraft:audio-cache", { detail: { assetId, decodedBytes } }));
  }
}

function dbToGain(decibels: number): number { return Math.pow(10, decibels / 20); }

function makeTrackFx(track: Track, nodes: GraphNodes): Tone.ToneAudioNode {
  const active = track.fx.filter(effect => effect.enabled);
  let previous: Tone.ToneAudioNode = nodes.input;
  const connect = (node: Tone.ToneAudioNode): void => { previous.connect(node); previous = node; };
  const eq = active.find(effect => effect.type === "eq3");
  if (eq) {
    const node = new Tone.EQ3(
      Number(eq.parameters.low ?? 0), Number(eq.parameters.mid ?? 0), Number(eq.parameters.high ?? 0),
    );
    nodes.nodes.push(node);
    connect(node);
  }
  const reverb = active.find(effect => effect.type === "reverb");
  if (reverb) {
    const preset = String(reverb.parameters.preset ?? "Studio");
    const decay = preset === "Temple" ? 5.5 : preset === "Hall" ? 3.8 : 1.35;
    const node = new Tone.Reverb({ decay, wet: Number(reverb.parameters.wet ?? 0.18) });
    nodes.reverbs.push(node);
    nodes.nodes.push(node);
    connect(node);
  }
  const delay = active.find(effect => effect.type === "delay");
  if (delay) {
    const node = new Tone.FeedbackDelay(String(delay.parameters.time ?? "8n"), Number(delay.parameters.feedback ?? 0.2));
    nodes.nodes.push(node);
    connect(node);
  }
  const compressor = active.find(effect => effect.type === "compressor");
  if (compressor) {
    const node = new Tone.Compressor(Number(compressor.parameters.threshold ?? -18), Number(compressor.parameters.ratio ?? 3));
    nodes.nodes.push(node);
    connect(node);
  }
  previous.connect(nodes.output);
  return nodes.output;
}

function createGraph(track: Track, master: Tone.Limiter, players: Tone.Player[], reverbs: Tone.Reverb[]): GraphNodes {
  const input = new Tone.Gain(dbToGain(track.gainDb));
  const output = new Tone.Panner(track.pan);
  const meter = new Tone.Meter({ smoothing: 0.72 });
  const graph: GraphNodes = { input, output, meter, players, reverbs, nodes: [input, output, meter] };
  makeTrackFx(track, graph);
  output.connect(meter);
  meter.connect(master);
  return graph;
}

function clipFades(track: Track, clip: Clip): { fadeIn: number; fadeOut: number } {
  const earlier = track.clips
    .filter(item => item.id !== clip.id && !item.muted && item.start < clip.start && item.start + item.duration > clip.start)
    .sort((a, b) => b.start - a.start)[0];
  const later = track.clips
    .filter(item => item.id !== clip.id && !item.muted && item.start > clip.start && item.start < clip.start + clip.duration)
    .sort((a, b) => a.start - b.start)[0];
  const fadeIn = Math.min(clip.duration, Math.max(clip.fadeIn, earlier ? earlier.start + earlier.duration - clip.start : 0));
  const fadeOut = Math.min(Math.max(0, clip.duration - fadeIn),
    Math.max(clip.fadeOut, later ? clip.start + clip.duration - later.start : 0));
  return { fadeIn, fadeOut };
}

function scheduleClipGain(
  parameter: Tone.Gain["gain"], clip: Clip, elapsed: number, duration: number,
  fades: { fadeIn: number; fadeOut: number }, time: number,
): void {
  const endElapsed = Math.min(clip.duration, elapsed + duration);
  const points = [elapsed, endElapsed];
  const fadeOutStart = clip.duration - fades.fadeOut;
  if (fades.fadeIn > elapsed && fades.fadeIn < endElapsed) points.push(fades.fadeIn);
  if (fadeOutStart > elapsed && fadeOutStart < endElapsed) points.push(fadeOutStart);
  points.sort((a, b) => a - b);
  parameter.setValueAtTime(fadeGain(clip, elapsed, fades), time);
  for (const point of points.slice(1)) {
    parameter.linearRampToValueAtTime(fadeGain(clip, point, fades), time + point - elapsed);
  }
}

function isTrackAudible(track: Track, project: Project): boolean {
  const hasSolo = project.tracks.some(candidate => candidate.solo);
  return !track.mute && (!hasSolo || track.solo);
}

function fadeGain(clip: Clip, elapsed: number, fades = { fadeIn: clip.fadeIn, fadeOut: clip.fadeOut }): number {
  let gain = dbToGain(clip.gainDb);
  if (fades.fadeIn > 0) gain *= Math.min(1, elapsed / fades.fadeIn);
  const remaining = clip.duration - elapsed;
  if (fades.fadeOut > 0) gain *= Math.min(1, remaining / fades.fadeOut);
  return gain;
}

/** Playback and offline export use the same per-track node builder and signal order. */
export class AudioEngine {
  private scheduled: Tone.Player[] = [];
  private master: Tone.Limiter | null = null;
  private fft: Tone.FFT | null = null;
  private meters = new Map<string, Tone.Meter>();
  private activeNodes: Tone.ToneAudioNode[] = [];
  private graphConnected = false;

  async ensureReady(): Promise<void> {
    await Tone.start();
    if (!this.master) this.master = new Tone.Limiter(-1);
    if (!this.fft) this.fft = new Tone.FFT(1024);
    if (!this.graphConnected) {
      this.master.connect(this.fft);
      this.fft.toDestination();
      this.graphConnected = true;
    }
  }

  async play(project: Project, fromSeconds: number): Promise<void> {
    await this.ensureReady();
    this.stop();
    const master = this.master!;
    const graphPlayers: Tone.Player[] = [];
    const reverbs: Tone.Reverb[] = [];
    this.scheduled = graphPlayers;
    try {
    for (const track of project.tracks) {
      if (!isTrackAudible(track, project)) continue;
      const nodes = createGraph(track, master, graphPlayers, reverbs);
      this.activeNodes.push(...nodes.nodes);
      this.meters.set(track.id, nodes.meter);
      for (const clip of track.clips) {
        if (clip.muted || clip.duration <= 0 || clip.start + clip.duration <= fromSeconds) continue;
        const buffer = await loadAudioAsset(clip.assetId);
        const elapsed = Math.max(0, fromSeconds - clip.start);
        const player = new Tone.Player(buffer);
        const fades = clipFades(track, clip);
        const clipGain = new Tone.Gain(fadeGain(clip, elapsed, fades));
        const pitchNode = clip.pitchShift ? new Tone.PitchShift(clip.pitchShift) : null;
        this.activeNodes.push(clipGain);
        if (pitchNode) {
          this.activeNodes.push(pitchNode);
          player.connect(pitchNode);
          pitchNode.connect(clipGain);
        } else {
          player.connect(clipGain);
        }
        clipGain.connect(nodes.input);
        const startAt = Math.max(clip.start, fromSeconds);
        const offset = clip.offset + elapsed;
        const duration = clip.duration - elapsed;
        Tone.getTransport().schedule((time) => {
          player.start(time, offset, duration);
          scheduleClipGain(clipGain.gain, clip, elapsed, duration, fades, time);
        }, startAt);
        graphPlayers.push(player);
      }
      this.meters.set(track.id, nodes.meter);
    }
    await Promise.all(reverbs.map(reverb => reverb.ready));
    Tone.getTransport().seconds = fromSeconds;
    Tone.getTransport().start();
    } catch (error) {
      this.stop();
      for (const player of graphPlayers) {
        try { player.dispose(); } catch { /* The player may already be disposed. */ }
      }
      throw error;
    }
  }

  stop(): void {
    Tone.getTransport().stop();
    Tone.getTransport().cancel(0);
    for (const player of this.scheduled) {
      try { player.stop(); player.dispose(); } catch { /* Player may have already completed. */ }
    }
    this.scheduled = [];
    for (const node of this.activeNodes) {
      try { node.dispose(); } catch { /* The audio context may have already disposed the node. */ }
    }
    this.activeNodes = [];
    this.meters.clear();
  }

  async previewAsset(assetId: string): Promise<void> {
    const buffer = await loadAudioAsset(assetId);
    const previewTrack: Track = {
      id: "raga-preview", name: "Raga preview", type: "melodic", gainDb: -2, pan: 0,
      mute: false, solo: false, arm: false, fx: [],
      clips: [{ id: "preview", assetId, start: 0, offset: 0, duration: buffer.duration,
        gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null }],
    };
    const previewProject: Project = { id: "raga-preview", name: "Raga preview", bpm: 112,
      beatOffset: 0, tonic: 60, ragaId: null, taalId: null, tracks: [previewTrack], sections: [] };
    await this.play(previewProject, 0);
  }

  get seconds(): number { return Tone.getTransport().seconds; }
  getFft(): Float32Array { return this.fft?.getValue() as Float32Array ?? new Float32Array(0); }
  getMeter(trackId: string): [number, number] {
    const value = this.meters.get(trackId)?.getValue();
    const normalize = (decibels: number): number => Math.max(0, Math.min(1, (decibels + 60) / 60));
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
      const channels = Array.from(value as ArrayLike<number>);
      return [normalize(channels[0] ?? -60), normalize(channels[1] ?? channels[0] ?? -60)];
    }
    if (typeof value === "number") return [normalize(value), normalize(value)];
    return [0, 0];
  }

  async renderOffline(project: Project, start = 0, end?: number): Promise<Blob> {
    const stopAt = Math.max(start + 0.01, end ?? Math.max(300, ...project.tracks.flatMap(track => track.clips.map(clip => clip.start + clip.duration))));
    const totalFrames = Math.ceil((stopAt - start) * 48000);
    const chunks: BlobPart[] = [];
    const chunkSeconds = 20;
    let renderedFrames = 0;
    // Render sequentially so the offline mix never allocates the entire 15-minute output buffer.
    while (renderedFrames < totalFrames) {
      const segmentStart = start + renderedFrames / 48000;
      const segmentFrames = Math.min(Math.ceil(chunkSeconds * 48000), totalFrames - renderedFrames);
      const segmentDuration = segmentFrames / 48000;
      const segmentEnd = segmentStart + segmentDuration;
      // Re-render a short pre-roll on each chunk so reverb/delay tails are warm
      // before the first exported frame. This bounds offline buffer memory.
      const preRoll = Math.min(6.0, Math.max(0, segmentStart - start));
      const renderStart = segmentStart - preRoll;
      const renderDuration = preRoll + segmentDuration;
      const before = new Set(decodedAudio.keys());
      const audioById = new Map<string, AudioBuffer>();
      for (const track of project.tracks) {
        if (!isTrackAudible(track, project)) continue;
        for (const clip of track.clips) {
          if (!clip.muted && clip.start + clip.duration > renderStart && clip.start < segmentEnd && !audioById.has(clip.assetId)) {
            audioById.set(clip.assetId, await loadAudioAsset(clip.assetId));
          }
        }
      }
      const rendered = await Tone.Offline(async () => {
        const limiter = new Tone.Limiter(-1);
        const masterFft = new Tone.FFT(1024);
        limiter.connect(masterFft);
        masterFft.toDestination();
        const allReverbs: Tone.Reverb[] = [];
        for (const track of project.tracks) {
          if (!isTrackAudible(track, project)) continue;
          const trackPlayers: Tone.Player[] = [];
          const graph = createGraph(track, limiter, trackPlayers, allReverbs);
          for (const clip of track.clips) {
            if (clip.muted || clip.start + clip.duration <= renderStart || clip.start >= segmentEnd) continue;
            const buffer = audioById.get(clip.assetId);
            if (!buffer) continue;
            const relativeStart = Math.max(clip.start, renderStart);
            const elapsed = relativeStart - clip.start;
            const clipDuration = Math.min(clip.duration - elapsed, segmentEnd - relativeStart);
            if (clipDuration <= 0) continue;
            const player = new Tone.Player(buffer);
            const pitchNode = clip.pitchShift ? new Tone.PitchShift(clip.pitchShift) : null;
            const fades = clipFades(track, clip);
            const gain = new Tone.Gain(fadeGain(clip, elapsed, fades));
            if (pitchNode) {
              player.connect(pitchNode);
              pitchNode.connect(gain);
            } else {
              player.connect(gain);
            }
            gain.connect(graph.input);
            const time = relativeStart - renderStart;
            player.start(time, clip.offset + elapsed, clipDuration);
            scheduleClipGain(gain.gain, clip, elapsed, clipDuration, fades, time);
          }
        }
        // Reverb impulse responses must be ready before Tone.Offline closes the context.
        await Promise.all(allReverbs.map(reverb => reverb.ready));
      }, renderDuration, 2, 48000);
      const discardFrames = Math.round(preRoll * 48000);
      const outputFrames = rendered.length - discardFrames;
      const interleaved = new Float32Array(outputFrames * rendered.numberOfChannels);
      const data = Array.from({ length: rendered.numberOfChannels }, (_, channel) => rendered.getChannelData(channel));
      let cursor = 0;
      for (let frame = discardFrames; frame < rendered.length; frame += 1) {
        for (let channel = 0; channel < rendered.numberOfChannels; channel += 1) interleaved[cursor++] = data[channel][frame];
      }
      chunks.push(interleaved.buffer);
      renderedFrames += outputFrames;
      for (const assetId of audioById.keys()) if (!before.has(assetId)) releaseAudioAsset(assetId);
    }
    const header = floatWavHeader(totalFrames, 2, 48000);
    return new Blob([header, ...chunks], { type: "audio/wav" });
  }

  dispose(): void { this.stop(); this.master?.dispose(); this.fft?.dispose(); this.master = null; this.fft = null; }
}

function floatWavHeader(frames: number, channels: number, sampleRate: number): ArrayBuffer {
  const dataSize = frames * channels * 4;
  const array = new ArrayBuffer(44);
  const view = new DataView(array);
  const write = (offset: number, value: string): void => { for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index)); };
  write(0, "RIFF"); view.setUint32(4, 36 + dataSize, true); write(8, "WAVE"); write(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 3, true); view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * 4, true);
  view.setUint16(32, channels * 4, true); view.setUint16(34, 32, true); write(36, "data"); view.setUint32(40, dataSize, true);
  return array;
}

export async function exportProject(project: Project, start = 0, end?: number): Promise<Blob> {
  const engine = new AudioEngine();
  try { return await engine.renderOffline(project, start, end); }
  finally { engine.dispose(); }
}

