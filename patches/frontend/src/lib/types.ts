export type TrackType = "vocals" | "melodic" | "percussion" | "drone" | "bass" | "recording" | "other";
export type SectionKind = "intro" | "verse" | "chorus" | "bridge" | "outro";

export interface BendPoint { time: number; semitones: number }
export interface ExpressionPoint { time: number; value: number }
export interface MidiNote { start: number; end: number; pitch: number; velocity: number; bol?: string | null; bends: BendPoint[] }
export interface MidiData { instrumentId: string; notes: MidiNote[]; expression: ExpressionPoint[] }
export interface Effect { type: "eq3" | "reverb" | "delay" | "compressor"; enabled: boolean; parameters: Record<string, number | string | boolean> }
export interface Clip {
  id: string; assetId: string; start: number; offset: number; duration: number; gainDb: number;
  fadeIn: number; fadeOut: number; pitchShift: number; muted: boolean; midi?: MidiData | null;
}
export interface Track {
  id: string; name: string; type: TrackType; gainDb: number; pan: number; mute: boolean;
  solo: boolean; arm: boolean; fx: Effect[]; clips: Clip[];
}
export interface Section { id: string; kind: SectionKind; startBar: number; endBar: number }
export interface Project {
  id: string; name: string; bpm: number; beatOffset: number; tonic: number;
  ragaId: string | null; taalId: string | null; tracks: Track[]; sections: Section[];
}
export interface Asset {
  asset_id: string; filename: string; kind: string; size_bytes: number;
  duration: number; sample_rate: number; channels: number;
}
export interface JobStatus {
  job_id: string; project_id?: string; stage: string; progress: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  result?: Record<string, unknown> | null; error?: string | null;
}
export interface Instrument {
  id: string; name: string; type: "melodic" | "percussion" | "drone" | "pad";
  program: number; bank: number; playable_range: number[]; supports_bend: boolean;
  native_pitch: number; stand_in: boolean; bol_to_midi?: Record<string, number>;
}
export interface Raga {
  id: string; name: string; mood: string; time: string; aroha: string; avaroha: string;
  vadi: string; samvadi: string; pakad: string; verified: boolean; audition_asset_id?: string | null;
}
export interface Taal {
  id: string; name: string; matras: number; vibhag: number[];
  theka: (string | string[])[]; verified: boolean;
}

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000";

export function createEmptyProject(id: string, name = "Untitled Session"): Project {
  return {
    id, name, bpm: 120, beatOffset: 0, tonic: 60, ragaId: null, taalId: null, sections: [],
    tracks: [
      { id: crypto.randomUUID(), name: "Vocals", type: "vocals", gainDb: 0, pan: 0, mute: false, solo: false, arm: false, fx: [], clips: [] },
      { id: crypto.randomUUID(), name: "Melody", type: "melodic", gainDb: 0, pan: 0, mute: false, solo: false, arm: false, fx: [], clips: [] },
      { id: crypto.randomUUID(), name: "Percussion", type: "percussion", gainDb: 0, pan: 0, mute: false, solo: false, arm: false, fx: [], clips: [] },
      { id: crypto.randomUUID(), name: "Drone", type: "drone", gainDb: -8, pan: 0, mute: false, solo: false, arm: false, fx: [], clips: [] },
    ],
  };
}

export interface Health {
  status: "healthy" | "degraded"; app: string; environment: string;
  services: Record<string, { available: boolean; version?: string | null; reason?: string }>;
  limits: { source_upload_bytes: number; export_upload_bytes: number; audio_duration_seconds: number };
  runtime: { model_quality: "fast" | "best" };
}
