import { API_BASE } from "./types";
import type { Asset, JobStatus, Project } from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { Accept: "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const body = await response.json() as { detail?: string };
      detail = body.detail ?? detail;
    } catch { /* Response was not JSON. */ }
    throw new Error(detail);
  }
  return response.json() as Promise<T>;
}

export const api = {
  createProject: (name: string) => request<Project>("/api/projects", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
  }),
  listProjects: () => request<Project[]>("/api/projects"),
  getProject: (id: string) => request<Project>(`/api/projects/${encodeURIComponent(id)}`),
  stemAudit: (projectId: string, deckId: "A" | "B" = "A") => request<{
    status: "passed" | "failed"; error?: string; note?: string; assets?: Record<string, string>;
    diagnostics?: { stems?: Record<string, { relative_rms_to_source?: number; source_correlation?: number; rms?: number; peak?: number }> };
  }>(`/api/projects/${encodeURIComponent(projectId)}/stem-audit?deck_id=${deckId}`),
  cancelJob: (jobId: string) => request<JobStatus>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
  }),
  waveform: (assetId: string, buckets = 1800) => request<{ asset_id: string; duration: number; sample_rate: number; peaks: number[] }>(
    `/api/assets/${encodeURIComponent(assetId)}/waveform?buckets=${buckets}`),
  downloadAsset: async (assetId: string): Promise<{ blob: Blob; filename: string }> => {
    const response = await fetch(`${API_BASE}/api/assets/${encodeURIComponent(assetId)}`);
    if (!response.ok) throw new Error(`Export asset could not be downloaded (${response.status})`);
    const disposition = response.headers.get("content-disposition") ?? "";
    const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const ordinary = disposition.match(/filename="?([^";]+)"?/i)?.[1];
    let filename = "swarcraft-export.bin";
    try { filename = encoded ? decodeURIComponent(encoded) : ordinary ?? filename; }
    catch { filename = ordinary ?? filename; }
    return { blob: await response.blob(), filename };
  },
  saveProject: (project: Project) => request<Project>(`/api/projects/${encodeURIComponent(project.id)}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(project),
  }),
  upload: async (projectId: string, file: File | Blob, filename: string, kind: string): Promise<Asset> => {
    const body = new FormData();
    body.append("file", file, filename);
    body.append("kind", kind);
    return request<Asset>(`/api/projects/${encodeURIComponent(projectId)}/assets`, { method: "POST", body });
  },
  analyze: (assetId: string) => request<{
    bpm: number; beats: number[]; tonic: number;
    ragas: { id: string; confidence: number }[];
    taal: { id: string; confidence: number; fallback: boolean; method: string; note: string; alternatives: { id: string; name: string; score: number }[] };
    caveat: string;
  }>("/api/ai/analyze", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ asset_id: assetId }),
  }),
  separate: (projectId: string, assetId: string, quality: "fast" | "best", deckId: "A" | "B" = "A") => request<{ job_id: string }>("/api/ai/separate-stems", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project_id: projectId, asset_id: assetId, quality, deck_id: deckId }),
  }),
  vocalOctave: (projectId: string, assetId: string, semitones: -12 | 12) => request<{ job_id: string }>("/api/ai/vocal-octave", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ project_id: projectId, asset_id: assetId, semitones }),
  }),
  melody: (projectId: string, assetId: string, instrumentId: string, tonic: number,
    targetTrackId?: string, startSeconds = 0) => request<{ job_id: string }>("/api/ai/melody-to-instrument", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: projectId, asset_id: assetId, instrument_id: instrumentId,
      tonic, target_track_id: targetTrackId ?? null, start_seconds: startSeconds }),
  }),
  render: (payload: Record<string, unknown>) => request<{ job_id: string }>("/api/render", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }),
  generateTaal: (payload: Record<string, unknown>) => request<{ job_id: string }>("/api/taal/generate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }),
  previewTaal: async (taalId: string, bpm: number): Promise<Blob> => {
    const response = await fetch(`${API_BASE}/api/taal/preview`, {
      method: "POST",
      headers: { Accept: "audio/wav", "Content-Type": "application/json" },
      body: JSON.stringify({ taal_id: taalId, bpm }),
    });
    if (!response.ok) {
      let detail = `Taal preview failed (HTTP ${response.status})`;
      try { const body = await response.json() as { detail?: string }; detail = body.detail ?? detail; }
      catch { /* The server returned a non-JSON audio error. */ }
      throw new Error(detail);
    }
    return response.blob();
  },
  exportEncode: (payload: Record<string, unknown>) => request<{ job_id: string }>("/api/export/encode", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  }),
  instruments: () => request<{ instruments: import("./types").Instrument[] }>("/api/instruments"),
  ragas: () => request<{ ragas: import("./types").Raga[] }>("/api/ragas"),
  taals: () => request<{ taals: import("./types").Taal[] }>("/api/taals"),
  health: () => request<import("./types").Health>("/api/health"),
};

export async function waitForJob(jobId: string, onUpdate: (job: JobStatus) => void,
  signal?: AbortSignal): Promise<JobStatus> {
  const poll = async (): Promise<JobStatus> => request<JobStatus>(`/api/jobs/${encodeURIComponent(jobId)}`);
  const initial = await poll();
  onUpdate(initial);
  if (initial.status === "completed" || initial.status === "failed" || initial.status === "cancelled") return initial;
  const socketUrl = API_BASE.replace(/^http/, "ws") + `/ws/jobs/${encodeURIComponent(jobId)}`;
  return new Promise<JobStatus>((resolve, reject) => {
    let latest = initial;
    let settled = false;
    let pollHandle: ReturnType<typeof setInterval> | undefined;
    const finish = (job: JobStatus): void => {
      if (settled) return;
      settled = true;
      if (pollHandle) clearInterval(pollHandle);
      socket.close();
      resolve(job);
    };
    const socket = new WebSocket(socketUrl);
    const refresh = async (): Promise<void> => {
      try {
        const current = await poll();
        latest = current;
        onUpdate(current);
        if (current.status === "completed" || current.status === "failed" || current.status === "cancelled") finish(current);
      } catch { /* The socket may still be working; retry on the next interval. */ }
    };
    socket.onmessage = event => {
      try {
        latest = JSON.parse(String(event.data)) as JobStatus;
        onUpdate(latest);
        if (latest.status === "completed" || latest.status === "failed" || latest.status === "cancelled") finish(latest);
      } catch { /* Ignore malformed progress packets; polling will recover. */ }
    };
    socket.onerror = () => { void refresh(); };
    socket.onclose = () => { if (!settled) void refresh(); };
    pollHandle = setInterval(() => { void refresh(); }, 1600);
    signal?.addEventListener("abort", () => {
      if (!settled) { settled = true; if (pollHandle) clearInterval(pollHandle); socket.close(); reject(new DOMException("Job wait aborted", "AbortError")); }
    }, { once: true });
    void latest;
  });
}
