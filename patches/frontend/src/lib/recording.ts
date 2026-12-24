import { api } from "./api";
import type { Asset } from "./types";

export type RecorderState = "idle" | "count-in" | "recording" | "stopping";

export class TrackRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private frameHandle = 0;
  private state: RecorderState = "idle";
  private projectId = "";
  private filename = "recording.webm";
  private latencyOffset = 0;
  private countInAbort: AbortController | null = null;
  private maxDurationTimer: number | null = null;
  get lastLatencyOffsetMs(): number { return this.latencyOffset; }

  get currentState(): RecorderState { return this.state; }
  get waveformAnalyser(): AnalyserNode | null { return this.analyser; }

  private click(): void {
    if (!this.context) return;
    // The only oscillator in the browser audio engine: this short metronome/count-in click.
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 1250;
    gain.gain.setValueAtTime(0.16, this.context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.context.currentTime + 0.04);
    oscillator.connect(gain);
    gain.connect(this.context.destination);
    oscillator.start();
    oscillator.stop(this.context.currentTime + 0.045);
  }

  async start(projectId: string, bpm: number, countInBars: 1 | 2, latencyOffsetMs: number,
    onWaveform: (data: Uint8Array) => void, beatsPerBar = 4,
    onMaximumDuration?: () => void): Promise<void> {
    if (this.state !== "idle") throw new Error("Recorder is already active");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      throw new Error("This browser does not support microphone recording");
    }
    this.projectId = projectId;
    this.latencyOffset = Math.max(-500, Math.min(500, latencyOffsetMs));
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.context = new AudioContext();
    await this.context.resume();
    const source = this.context.createMediaStreamSource(this.stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    source.connect(this.analyser);
    const data = new Uint8Array(this.analyser.fftSize);
    const paint = (): void => {
      if (!this.analyser) return;
      this.analyser.getByteTimeDomainData(data);
      onWaveform(data.slice());
      this.frameHandle = requestAnimationFrame(paint);
    };
    paint();
    const beatMs = 60_000 / bpm;
    this.state = "count-in";
    const controller = new AbortController();
    this.countInAbort = controller;
    for (let beat = 0; beat < countInBars * beatsPerBar; beat += 1) {
      if (controller.signal.aborted) throw new DOMException("Count-in cancelled", "AbortError");
      this.click();
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(resolve, beatMs);
        controller.signal.addEventListener("abort", () => {
          window.clearTimeout(timer);
          reject(new DOMException("Count-in cancelled", "AbortError"));
        }, { once: true });
      });
    }
    this.countInAbort = null;
    const preferred = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm"];
    const mimeType = preferred.find(type => MediaRecorder.isTypeSupported(type));
    this.recorder = mimeType ? new MediaRecorder(this.stream, { mimeType }) : new MediaRecorder(this.stream);
    this.filename = `recording-${new Date().toISOString().replace(/[:.]/g, "-")}.${this.recorder.mimeType.includes("ogg") ? "ogg" : "webm"}`;
    this.chunks = [];
    this.recorder.addEventListener("dataavailable", event => { if (event.data.size > 0) this.chunks.push(event.data); });
    this.recorder.start(1000);
    this.state = "recording";
    if (onMaximumDuration) this.maxDurationTimer = window.setTimeout(onMaximumDuration, 900_000);
  }

  async stop(): Promise<Asset> {
    if (!this.recorder || this.state !== "recording") throw new Error("There is no active recording to stop");
    this.state = "stopping";
    const recorder = this.recorder;
    try {
      const blob = await new Promise<Blob>((resolve, reject) => {
        recorder.addEventListener("error", event => reject(new Error(`Recorder failed: ${String(event)}`)), { once: true });
        recorder.addEventListener("stop", () => resolve(new Blob(this.chunks, { type: recorder.mimeType || "audio/webm" })), { once: true });
        recorder.stop();
      });
      if (blob.size === 0) throw new Error("The recording contains no audio data");
      // Stopping always uploads an editable timeline asset. It deliberately never creates a download.
      return await api.upload(this.projectId, blob, this.filename, "recording");
    } finally {
      this.cleanup();
    }
  }

  cancel(): void {
    this.countInAbort?.abort();
    this.countInAbort = null;
    if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
    this.cleanup();
  }

  private cleanup(): void {
    if (this.maxDurationTimer !== null) window.clearTimeout(this.maxDurationTimer);
    this.maxDurationTimer = null;
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.stream?.getTracks().forEach(track => track.stop());
    void this.context?.close();
    this.stream = null;
    this.recorder = null;
    this.analyser = null;
    this.context = null;
    this.chunks = [];
    this.state = "idle";
  }
}
