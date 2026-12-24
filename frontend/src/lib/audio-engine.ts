"use client";

import * as Tone from "tone";
import type { Clip, DeckId, Effect, Project, Track } from "@/lib/types";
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

function boardGainDb(project: Project, track: Track, applyCrossfader = true): number {
  const deckId = track.deckId ?? "A";
  const board = project.soundboards?.find(item => item.id === deckId);
  if (!applyCrossfader) return Number(board?.gainDb ?? 0);
  const crossfader = Math.max(-1, Math.min(1, project.crossfader ?? 0));
  const linear = deckId === "A"
    ? Math.cos(((crossfader + 1) / 2) * Math.PI / 2)
    : Math.sin(((crossfader + 1) / 2) * Math.PI / 2);
  return Number(board?.gainDb ?? 0) + 20 * Math.log10(Math.max(0.0001, linear));
}

function createGraph(track: Track, master: Tone.Limiter, players: Tone.Player[], reverbs: Tone.Reverb[], project?: Project, applyCrossfader = true): GraphNodes {
  const input = new Tone.Gain(dbToGain(track.gainDb + (project ? boardGainDb(project, track, applyCrossfader) : 0)));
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

function isTrackAudible(track: Track, project: Project, includeReferences = false, deckIds?: string[]): boolean {
  const hasSolo = project.tracks.some(candidate => candidate.solo && (!deckIds || deckIds.includes(candidate.deckId ?? "A")));
  const deckId = track.deckId ?? "A";
  if (deckIds && !deckIds.includes(deckId)) return false;
  if (track.isReference && !includeReferences) return false;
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
interface DeckPlaybackState {
  startedAt: number;
  fromSeconds: number;
  players: Tone.Player[];
  nodes: Tone.ToneAudioNode[];
  trackIds: string[];
  trackInputs: Map<string, Tone.Gain>;
  trackBaseGains: Map<string, number>;
}

/**
 * Playback is scheduled against the Web Audio clock per soundboard. Tone.Transport
 * is a process-wide singleton, so using it for both boards made one deck stop the
 * other. Direct Player scheduling gives each board its own clock and stop scope.
 */
export class AudioEngine {
  private master: Tone.Limiter | null = null;
  private fft: Tone.FFT | null = null;
  private meters = new Map<string, Tone.Meter>();
  private playbacks = new Map<DeckId, DeckPlaybackState>();
  private positions = new Map<DeckId, number>([["A", 0], ["B", 0]]);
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

  async playDeck(project: Project, deckId: DeckId, fromSeconds = 0, includeReferences = false): Promise<void> {
    await this.ensureReady();
    this.stopDeck(deckId, false);

    const master = this.master!;
    const players: Tone.Player[] = [];
    const reverbs: Tone.Reverb[] = [];
    const nodes: Tone.ToneAudioNode[] = [];
    const trackIds: string[] = [];
    const trackInputs = new Map<string, Tone.Gain>();
    const trackBaseGains = new Map<string, number>();
    const startPosition = Math.max(0, fromSeconds);
    const audibleTracks = project.tracks.filter(track => isTrackAudible(track, project, includeReferences, [deckId]));

    try {
      const assetIds = [...new Set(audibleTracks.flatMap(track => track.clips
        .filter(clip => !clip.muted && clip.duration > 0 && clip.start + clip.duration > startPosition)
        .map(clip => clip.assetId)))];
      if (!assetIds.length) throw new Error(`Soundboard ${deckId} has no unmuted audio clips to play.`);
      const loaded = await Promise.all(assetIds.map(async assetId => [assetId, await loadAudioAsset(assetId)] as const));
      const buffers = new Map(loaded);
      const graphs = new Map<string, GraphNodes>();

      // Build and fully initialize the deck's effect graph before scheduling audio.
      for (const track of audibleTracks) {
        const graph = createGraph(track, master, players, reverbs, project, true);
        graphs.set(track.id, graph);
        nodes.push(...graph.nodes);
        trackIds.push(track.id);
        trackInputs.set(track.id, graph.input);
        trackBaseGains.set(track.id, Number(graph.input.gain.value));
        this.meters.set(track.id, graph.meter);
      }
      await Promise.all(reverbs.map(reverb => reverb.ready));
      const startAt = Tone.now() + 0.045;

      for (const track of audibleTracks) {
        const graph = graphs.get(track.id);
        if (!graph) continue;
        for (const clip of track.clips) {
          if (clip.muted || clip.duration <= 0 || clip.start + clip.duration <= startPosition) continue;
          const buffer = buffers.get(clip.assetId);
          if (!buffer) continue;
          const elapsed = Math.max(0, startPosition - clip.start);
          const player = new Tone.Player(buffer);
          const fades = clipFades(track, clip);
          const clipGain = new Tone.Gain(fadeGain(clip, elapsed, fades));
          const pitchNode = clip.pitchShift ? new Tone.PitchShift(clip.pitchShift) : null;
          nodes.push(clipGain);
          if (pitchNode) {
            nodes.push(pitchNode);
            player.connect(pitchNode);
            pitchNode.connect(clipGain);
          } else {
            player.connect(clipGain);
          }
          clipGain.connect(graph.input);

          const delay = Math.max(0, clip.start - startPosition);
          const when = startAt + delay;
          const offset = clip.offset + elapsed;
          const duration = clip.duration - elapsed;
          scheduleClipGain(clipGain.gain, clip, elapsed, duration, fades, when);
          player.start(when, offset, duration);
          players.push(player);
        }
      }

      this.positions.set(deckId, startPosition);
      this.playbacks.set(deckId, {
        startedAt: startAt, fromSeconds: startPosition, players, nodes, trackIds,
        trackInputs, trackBaseGains,
      });
    } catch (error) {
      for (const player of players) {
        try { player.stop(); player.dispose(); } catch { /* A partially-created player may already be stopped. */ }
      }
      for (const node of nodes) {
        try { node.dispose(); } catch { /* A partially-created node may already be disposed. */ }
      }
      for (const trackId of trackIds) this.meters.delete(trackId);
      throw error;
    }
  }

  /** Compatibility wrapper used by the asset previewer and older call sites. */
  async play(project: Project, fromSeconds: number, deckIds?: string[], includeReferences = false): Promise<void> {
    const decks: DeckId[] = deckIds
      ? deckIds.filter((deck): deck is DeckId => deck === "A" || deck === "B")
      : ["A", "B"];
    if (!deckIds) this.stop();
    for (const deck of decks) await this.playDeck(project, deck, fromSeconds, includeReferences);
  }

  getDeckSeconds(deckId: DeckId): number {
    const state = this.playbacks.get(deckId);
    if (!state) return this.positions.get(deckId) ?? 0;
    return Math.max(0, state.fromSeconds + Tone.now() - state.startedAt);
  }

  /** Instantly mutes an already-playing slot without restarting its soundboard. */
  setTrackMuted(deckId: DeckId, trackId: string, muted: boolean): boolean {
    const playback = this.playbacks.get(deckId);
    const input = playback?.trackInputs.get(trackId);
    if (!playback || !input) return false;
    const target = muted ? 0 : (playback.trackBaseGains.get(trackId) ?? 1);
    const now = Tone.now();
    input.gain.cancelScheduledValues(now);
    input.gain.rampTo(target, 0.025, now);
    return true;
  }

  isDeckPlaying(deckId: DeckId): boolean {
    return this.playbacks.has(deckId);
  }

  stopDeck(deckId: DeckId, preservePosition = true): number {
    const state = this.playbacks.get(deckId);
    const position = state ? this.getDeckSeconds(deckId) : (this.positions.get(deckId) ?? 0);
    this.positions.set(deckId, preservePosition ? position : 0);
    if (!state) return this.positions.get(deckId) ?? 0;

    for (const player of state.players) {
      try { player.stop(); player.dispose(); } catch { /* The player may have completed naturally. */ }
    }
    for (const node of state.nodes) {
      try { node.dispose(); } catch { /* The audio context may already have disposed the node. */ }
    }
    for (const trackId of state.trackIds) this.meters.delete(trackId);
    this.playbacks.delete(deckId);
    return this.positions.get(deckId) ?? 0;
  }

  stop(): void {
    this.stopDeck("A", false);
    this.stopDeck("B", false);
    this.meters.clear();
  }

  async previewAsset(assetId: string): Promise<void> {
    const buffer = await loadAudioAsset(assetId);
    const previewTrack: Track = {
      id: "audio-preview", name: "Audio preview", type: "melodic", gainDb: -2, pan: 0,
      deckId: "A", mute: false, solo: false, arm: false, fx: [],
      clips: [{ id: "preview", assetId, start: 0, offset: 0, duration: buffer.duration,
        gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null }],
    };
    const previewProject: Project = { id: "audio-preview", name: "Audio preview", bpm: 112,
      beatOffset: 0, tonic: 60, ragaId: null, taalId: null, tracks: [previewTrack], sections: [],
      soundboards: [{ id: "A", name: "Preview", bpm: 112, beatOffset: 0, taalId: null, sourceAssetId: null, sourceFilename: null, gainDb: 0 },
        { id: "B", name: "B", bpm: 112, beatOffset: 0, taalId: null, sourceAssetId: null, sourceFilename: null, gainDb: 0 }], crossfader: 0 };
    this.stop();
    await this.playDeck(previewProject, "A", 0);
  }

  get seconds(): number { return this.getDeckSeconds("A"); }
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
          const graph = createGraph(track, limiter, trackPlayers, allReverbs, project);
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

  dispose(): void {
    this.stop();
    this.master?.dispose();
    this.fft?.dispose();
    this.master = null;
    this.fft = null;
    this.graphConnected = false;
  }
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

