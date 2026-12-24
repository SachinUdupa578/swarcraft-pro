"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { api, waitForJob } from "@/lib/api";
import { AudioEngine, audioMemoryWarning, decodedAudioBytes, exportProject } from "@/lib/audio-engine";
import { TrackRecorder } from "@/lib/recording";
import { setFade, snapTime, splitClip } from "@/lib/timeline";
import { createEmptyProject } from "@/lib/types";
import type { Asset, Clip, Effect, Health, Instrument, JobStatus, Project, Track, TrackType } from "@/lib/types";
import { useStudioStore } from "@/store/studio-store";
import { Waveform } from "@/components/waveform";

const TRACK_COLORS: Record<TrackType, string> = {
  vocals: "#ec70a8", melodic: "#e8b45b", percussion: "#56c6a6",
  drone: "#9a8be8", bass: "#70a7e8", recording: "#64c7d5", other: "#a7a7b5",
};

const CATEGORY_META: { type: TrackType; title: string; hint: string; icon: string }[] = [
  { type: "vocals", title: "Voices", hint: "Lead · doubles · harmonies · guest vocals", icon: "◉" },
  { type: "melodic", title: "Melody & Indian instruments", hint: "Sitar · bansuri · sarangi · veena · santoor", icon: "♫" },
  { type: "percussion", title: "Percussion", hint: "Tabla · dholak · mridangam · pakhawaj", icon: "◈" },
  { type: "bass", title: "Bass", hint: "Low-end layers and replacement parts", icon: "▤" },
  { type: "drone", title: "Drone & pads", hint: "Tanpura · shruti box · sustained layers", icon: "〰" },
  { type: "other", title: "Other layers", hint: "Atmosphere · textures · extra audio", icon: "◇" },
];

function uid(): string { return crypto.randomUUID(); }
function makeTrack(name: string, type: TrackType): Track {
  return { id: uid(), name, type, gainDb: 0, pan: 0, mute: false, solo: false, arm: false, fx: [], clips: [] };
}
function makeClip(asset: Asset, start: number): Clip {
  return { id: uid(), assetId: asset.asset_id, start: Math.max(0, start), offset: 0,
    duration: Math.max(0.01, asset.duration), gainDb: 0, fadeIn: 0, fadeOut: 0,
    pitchShift: 0, muted: false, midi: null };
}
function formatTime(value: number): string {
  const safe = Math.max(0, value);
  const minutes = Math.floor(safe / 60);
  const seconds = Math.floor(safe % 60);
  const hundredths = Math.floor((safe % 1) * 100);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(hundredths).padStart(2, "0")}`;
}
function laneBaseName(type: TrackType, instrument?: Instrument): string {
  if (type === "vocals") return "Voice";
  if (type === "melodic") return instrument?.name ?? "Melody";
  if (type === "percussion") return instrument?.name ?? "Percussion";
  if (type === "bass") return "Bass";
  if (type === "drone") return instrument?.name ?? "Drone";
  if (type === "recording") return "Recording";
  return "Layer";
}
function nextLaneName(project: Project, type: TrackType, instrument?: Instrument): string {
  const base = laneBaseName(type, instrument);
  const count = project.tracks.filter(track => track.type === type && track.name.toLowerCase().startsWith(base.toLowerCase())).length;
  return `${base} ${count + 1}`;
}
export function StudioWorkspace() {
  const project = useStudioStore(state => state.project);
  const selectedTrackId = useStudioStore(state => state.selectedTrackId);
  const selectedClipIds = useStudioStore(state => state.selectedClipIds);
  const playhead = useStudioStore(state => state.playhead);
  const zoom = useStudioStore(state => state.zoom);
  const snap = useStudioStore(state => state.snap);
  const setProject = useStudioStore(state => state.setProject);
  const patchProject = useStudioStore(state => state.patchProject);
  const setSelection = useStudioStore(state => state.setSelection);
  const setPlayhead = useStudioStore(state => state.setPlayhead);
  const setZoom = useStudioStore(state => state.setZoom);
  const setSnap = useStudioStore(state => state.setSnap);

  const [health, setHealth] = useState<Health | null>(null);
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [selectedInstrumentId, setSelectedInstrumentId] = useState("sitar");
  const [selectedPercussionId, setSelectedPercussionId] = useState("tabla");
  const [selectedDroneId, setSelectedDroneId] = useState("tanpura");
  const [quality, setQuality] = useState<"fast" | "best">("fast");
  const [playing, setPlaying] = useState(false);
  const [auditionTrackId, setAuditionTrackId] = useState<string | null>(null);
  const [job, setJob] = useState<JobStatus | null>(null);
  const [stemAudit, setStemAudit] = useState<{
    status: "checking" | "passed" | "failed"; error?: string; note?: string;
    assets?: Record<string, string>;
    diagnostics?: { stems?: Record<string, { relative_rms_to_source?: number; source_correlation?: number }> };
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [saving, setSaving] = useState(false);
  const [showMixer, setShowMixer] = useState(true);
  const [liveMeters, setLiveMeters] = useState<Record<string, [number, number]>>({});
  const [recording, setRecording] = useState(false);
  const [memoryBytes, setMemoryBytes] = useState(0);
  const [copyTargetId, setCopyTargetId] = useState("");
  const [targetInstrumentId, setTargetInstrumentId] = useState("bansuri");
  const [loop, setLoop] = useState<{ start: number; end: number } | null>(null);
  const [effectsOpen, setEffectsOpen] = useState(false);
  const [selectedSection, setSelectedSection] = useState<"verse" | "chorus" | "bridge" | "intro" | "outro">("chorus");

  const sourceFileRef = useRef<HTMLInputElement>(null);
  const laneFileRef = useRef<HTMLInputElement>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const skipNextSaveRef = useRef(false);
  const jobRunningRef = useRef(false);
  const dragRef = useRef<{
    trackId: string;
    clipId: string;
    x: number;
    y: number;
    start: number;
    pointerId: number;
    moved: boolean;
  } | null>(null);
  const recorderRef = useRef<TrackRecorder | null>(null);
  const recordingStartRef = useRef(0);
  const recordingTrackIdRef = useRef<string | null>(null);
  const playheadRef = useRef(playhead);
  const autoMigratedProjectsRef = useRef(new Set<string>());
  const engine = useMemo(() => new AudioEngine(), []);

  const activeTrack = project?.tracks.find(track => track.id === selectedTrackId) ?? project?.tracks[0] ?? null;
  const selectedClip = activeTrack?.clips.find(clip => selectedClipIds.includes(clip.id)) ?? null;
  const selectedInstrument = instruments.find(item => item.id === selectedInstrumentId);
  const sourceAssetId = useMemo(() => {
    const original = project?.tracks.find(track => track.name.toLowerCase().startsWith("original"));
    return original?.clips[0]?.assetId ?? null;
  }, [project]);
  const duration = useMemo(() => Math.max(60, ...((project?.tracks ?? []).flatMap(track =>
    track.clips.map(clip => clip.start + clip.duration))), loop?.end ?? 0), [project, loop]);
  const scale = 5.2 * zoom;
  const totalWidth = Math.max(1100, duration * scale + 100);
  const barSeconds = 60 / (project?.bpm ?? 120) * 4;
  const barCount = Math.ceil(duration / barSeconds);
  const tickEvery = barCount > 100 ? 8 : barCount > 56 ? 4 : barCount > 28 ? 2 : 1;
  const rulerTicks = Array.from({ length: Math.ceil(barCount / tickEvery) + 1 }, (_, index) => ({
    bar: index * tickEvery + 1, left: index * tickEvery * barSeconds * scale,
  }));
  const hasSeparatedStems = Boolean(
    project?.tracks.some(track => track.type === "vocals" && !track.name.toLowerCase().startsWith("original")
      && track.clips.some(clip => clip.assetId !== sourceAssetId))
    && project?.tracks.some(track => (track.type === "percussion" || track.name.toLowerCase().startsWith("drums"))
      && track.clips.length)
    && project?.tracks.some(track => track.type === "bass" && track.clips.length)
    && project?.tracks.some(track => track.type === "other" && track.clips.length),
  );
  const stemAuditionRows = useMemo(() => {
    if (!project || !stemAudit?.assets) return [];
    const labels = [
      ["vocals", "Vocals", "Voice only"],
      ["drums", "Percussion", "Tabla / percussion stem"],
      ["bass", "Bass", "Bass only"],
      ["other", "Other", "Mixed instrument residual"],
    ] as const;
    return labels.flatMap(([key, label, hint]) => {
      const assetId = stemAudit.assets?.[key];
      if (!assetId) return [];
      const track = project.tracks.find(item => item.clips.some(clip => clip.assetId === assetId));
      return track ? [{ key, label, hint, track }] : [];
    });
  }, [project, stemAudit?.assets]);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(current => current === message ? "" : current), 4200);
  }, []);

  const refreshProject = useCallback(async (projectId: string) => {
    const latest = await api.getProject(projectId);
    skipNextSaveRef.current = true;
    setProject(latest);
  }, [setProject]);

  useEffect(() => {
    let alive = true;
    const boot = async (): Promise<void> => {
      try {
        const [healthResult, instrumentResult, projects] = await Promise.all([
          api.health(), api.instruments(), api.listProjects(),
        ]);
        if (!alive) return;
        setHealth(healthResult);
        setInstruments(instrumentResult.instruments);
        if (instrumentResult.instruments.some(item => item.id === "bansuri")) setTargetInstrumentId("bansuri");
        if (instrumentResult.instruments.some(item => item.id === "tabla")) setSelectedPercussionId("tabla");
        if (instrumentResult.instruments.some(item => item.id === "tanpura")) setSelectedDroneId("tanpura");
        if (projects.length) {
          setProject(projects[0]);
        } else {
          const created = await api.createProject("Untitled Remix");
          const initial = createEmptyProject(created.id, created.name);
          initial.tracks = [
            makeTrack("Original · Reference", "vocals"),
            makeTrack("Voice 1", "vocals"),
            makeTrack("Sitar 1", "melodic"),
            makeTrack("Tabla 1", "percussion"),
          ];
          initial.tracks[0].mute = true;
          await api.saveProject(initial);
          if (alive) setProject(initial);
        }
      } catch (error) {
        notify(error instanceof Error ? error.message : "Could not connect to the SwarCraft backend");
      }
    };
    void boot();
    return () => { alive = false; engine.dispose(); };
  }, [engine, notify, setProject]);

  // Autosave is suspended while a worker mutates the same project. On completion
  // the browser reloads the authoritative server copy before saving resumes.
  useEffect(() => {
    if (!project) return;
    if (skipNextSaveRef.current) { skipNextSaveRef.current = false; return; }
    if (jobRunningRef.current) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      setSaving(true);
      void api.saveProject(project).catch(error => notify(error instanceof Error ? error.message : "Project autosave failed"))
        .finally(() => setSaving(false));
    }, 700);
    return () => { if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current); };
  }, [project, notify]);

  useEffect(() => { playheadRef.current = playhead; }, [playhead]);

  // Bring older sessions forward without deleting user work: merge a legacy
  // generated "Drums" lane into an empty Percussion lane and mute the full-mix
  // reference once all four separated lanes are present.
  useEffect(() => {
    if (!project || autoMigratedProjectsRef.current.has(project.id)) return;
    autoMigratedProjectsRef.current.add(project.id);
    const migrated = structuredClone(project);
    let changed = false;
    const legacyDrums = migrated.tracks.find(track => track.name.toLowerCase() === "drums" && track.clips.length > 0);
    const percussion = migrated.tracks.find(track => track.name.toLowerCase() === "percussion");
    if (legacyDrums && percussion && percussion.clips.length === 0) {
      percussion.clips = legacyDrums.clips;
      migrated.tracks = migrated.tracks.filter(track => track.id !== legacyDrums.id);
      changed = true;
    } else if (legacyDrums && !percussion) {
      legacyDrums.name = "Percussion";
      legacyDrums.type = "percussion";
      changed = true;
    }
    const original = migrated.tracks.find(track => track.name.toLowerCase().startsWith("original"));
    const vocals = migrated.tracks.some(track => track.type === "vocals"
      && !track.name.toLowerCase().startsWith("original") && track.clips.some(clip => clip.assetId !== sourceAssetId));
    const drums = migrated.tracks.some(track => (track.type === "percussion" || track.name.toLowerCase().startsWith("drums")) && track.clips.length);
    const bass = migrated.tracks.some(track => track.type === "bass" && track.clips.length);
    const other = migrated.tracks.some(track => track.type === "other" && track.clips.length);
    if (original && original.clips.length && vocals && drums && bass && other && !original.mute) {
      original.mute = true;
      changed = true;
    }
    if (changed) {
      skipNextSaveRef.current = true;
      setProject(migrated);
      void api.saveProject(migrated).catch(error => notify(error instanceof Error ? error.message : "Session migration could not be saved"));
      notify("Session updated: percussion lane consolidated and original reference muted.");
    }
  }, [project, project?.id, setProject, sourceAssetId, notify]);

  // Audit the currently attached stem files whenever a project with all four
  // generated lanes is loaded. This is a quick signal-level check, not a claim
  // that each instrument inside the broad "Other" stem has been isolated.
  useEffect(() => {
    if (!project || !hasSeparatedStems) { setStemAudit(null); return; }
    let alive = true;
    setStemAudit({ status: "checking" });
    void api.stemAudit(project.id).then(result => {
      if (alive) setStemAudit({ status: result.status, error: result.error, note: result.note, assets: result.assets, diagnostics: result.diagnostics });
    }).catch(error => {
      if (alive) setStemAudit({ status: "failed", error: error instanceof Error ? error.message : "Stem audit unavailable" });
    });
    return () => { alive = false; };
  }, [project?.id, hasSeparatedStems]);

  // Rebuild the live graph whenever mute/solo/volume/clip edits change the
  // project while audio is playing. Otherwise the UI state and sound diverge.
  useEffect(() => {
    if (!playing || !project) return;
    const handle = window.setTimeout(() => {
      const at = Math.min(playheadRef.current, Math.max(0, duration - 0.02));
      void engine.play(project, at).catch(error => notify(error instanceof Error ? error.message : "Live mix update failed"));
    }, 90);
    return () => window.clearTimeout(handle);
  }, [project, playing, engine, duration, notify]);

  useEffect(() => {
    if (!playing || !project) return;
    const handle = window.setInterval(() => {
      const seconds = engine.seconds;
      setPlayhead(seconds);
      const values: Record<string, [number, number]> = {};
      for (const track of project.tracks) values[track.id] = engine.getMeter(track.id);
      setLiveMeters(values);
      setMemoryBytes(decodedAudioBytes());
      if (loop && seconds >= loop.end) {
        void engine.play(project, loop.start).catch(error => notify(String(error)));
      } else if (seconds >= duration) {
        engine.stop(); setPlaying(false);
      }
    }, 80);
    return () => clearInterval(handle);
  }, [playing, project, engine, setPlayhead, loop, duration, notify]);

  const runJob = useCallback(async (jobId: string, projectId: string): Promise<JobStatus> => {
    jobRunningRef.current = true;
    setBusy(true);
    setJob({ job_id: jobId, stage: "queued", progress: 0, status: "queued" });
    try {
      const result = await waitForJob(jobId, setJob);
      if (result.status !== "completed") throw new Error(result.error ?? "Background processing failed");
      await refreshProject(projectId);
      setJob(result);
      return result;
    } finally {
      jobRunningRef.current = false;
      setBusy(false);
    }
  }, [refreshProject]);

  const addLane = (type: TrackType): string => {
    if (!project) return "";
    const preferredId = type === "percussion" ? selectedPercussionId : type === "drone" ? selectedDroneId : type === "melodic" ? selectedInstrumentId : "";
    const instrument = instruments.find(item => item.id === preferredId)
      ?? (type === "percussion" ? instruments.find(item => item.type === "percussion") : undefined)
      ?? (type === "drone" ? instruments.find(item => item.type === "drone" || item.type === "pad") : undefined)
      ?? (type === "melodic" ? selectedInstrument : undefined);
    const lane = makeTrack(nextLaneName(project, type, instrument), type);
    patchProject(draft => { draft.tracks.push(lane); });
    setSelection(lane.id, []);
    notify(`${lane.name} added`);
    return lane.id;
  };

  const changeTrack = (trackId: string, change: Partial<Track>): void => {
    patchProject(draft => {
      const track = draft.tracks.find(item => item.id === trackId);
      if (track) Object.assign(track, change);
    });
  };

  const changeClip = (trackId: string, clipId: string, change: Partial<Clip>): void => {
    patchProject(draft => {
      const track = draft.tracks.find(item => item.id === trackId);
      const clip = track?.clips.find(item => item.id === clipId);
      if (clip) Object.assign(clip, change);
    });
  };

  const uploadSong = async (file: File): Promise<void> => {
    if (!project) return;
    try {
      setBusy(true);
      notify(`Importing ${file.name}…`);
      const asset = await api.upload(project.id, file, file.name, "source");
      let originalTrackId = project.tracks.find(track => track.name.toLowerCase().startsWith("original"))?.id;
      if (!originalTrackId) {
        const original = makeTrack("Original · Reference", "vocals");
        original.mute = true;
        originalTrackId = original.id;
        patchProject(draft => { draft.tracks.unshift(original); });
      }
      const clip = makeClip(asset, 0);
      patchProject(draft => {
        const track = draft.tracks.find(item => item.id === originalTrackId);
        if (track) { track.clips = [clip]; track.mute = false; track.solo = false; }
        // A newly imported source is the audition mix until new stems exist.
        // Keep previous user lanes but park their clips muted to avoid summing
        // an old arrangement over a newly imported full-mix reference.
        for (const lane of draft.tracks) {
          if (lane.id !== originalTrackId && lane.clips.length) {
            lane.mute = true;
            lane.solo = false;
          }
        }
      });
      setSelection(originalTrackId, [clip.id]);
      const analysis = await api.analyze(asset.asset_id).catch(() => null);
      if (analysis && analysis.bpm >= 40 && analysis.bpm <= 240) {
        patchProject(draft => { draft.bpm = analysis.bpm; });
        notify(`Song imported · detected ${analysis.bpm.toFixed(1)} BPM. Run stem separation when ready.`);
      } else {
        notify("Song imported. Run stem separation when ready.");
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "Song import failed");
    } finally { setBusy(false); }
  };

  const addAudioToLane = async (file: File): Promise<void> => {
    if (!project || !activeTrack) return;
    try {
      setBusy(true);
      const asset = await api.upload(project.id, file, file.name, "recording");
      const clip = makeClip(asset, playhead);
      patchProject(draft => { draft.tracks.find(track => track.id === activeTrack.id)?.clips.push(clip); });
      setSelection(activeTrack.id, [clip.id]);
      notify(`${file.name} added to ${activeTrack.name}`);
    } catch (error) { notify(error instanceof Error ? error.message : "Audio import failed"); }
    finally { setBusy(false); }
  };

  const replaceSelectedClipAudio = async (file: File): Promise<void> => {
    if (!project || !activeTrack || !selectedClip) return;
    try {
      setBusy(true);
      const asset = await api.upload(project.id, file, file.name, "recording");
      // Replace only the selected region. Keep its timeline start and do not
      // extend past the region the user selected/split for replacement.
      changeClip(activeTrack.id, selectedClip.id, {
        assetId: asset.asset_id,
        offset: 0,
        duration: Math.max(0.01, Math.min(asset.duration, selectedClip.duration)),
        fadeIn: Math.min(selectedClip.fadeIn, asset.duration),
        fadeOut: Math.min(selectedClip.fadeOut, asset.duration),
      });
      notify(`Selected region replaced with ${file.name}`);
    } catch (error) { notify(error instanceof Error ? error.message : "Clip replacement failed"); }
    finally { setBusy(false); }
  };

  const separate = async (): Promise<void> => {
    if (!project || !sourceAssetId) { notify("Import a song first"); return; }
    if (busy) return;
    jobRunningRef.current = true;
    setBusy(true);
    if (saveTimerRef.current !== null) { window.clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    try {
      if (playing) { engine.stop(); setPlaying(false); }
      // Commit the exact current arrangement before the worker performs its
      // atomic stem attachment. This prevents a delayed browser autosave from
      // overwriting the worker's new clips at the end of separation.
      await api.saveProject(project);
      const queued = await api.separate(project.id, sourceAssetId, quality);
      setJob({ job_id: queued.job_id, project_id: project.id, stage: "queued", progress: 0, status: "queued" });
      notify("Stem separation started. The arrangement is saved and the worker is processing the song.");
      const result = await waitForJob(queued.job_id, setJob);
      if (result.status !== "completed") throw new Error(result.error ?? "Background separation failed");
      const resultAssets = result.result?.assets as Record<string, string> | undefined;
      if (!resultAssets || !["vocals", "drums", "bass", "other"].every(key => resultAssets[key])) {
        throw new Error("The worker completed without returning all four stem assets");
      }
      await refreshProject(project.id);
      setJob(result);
      notify("Four stems attached. The combined stem mix recreates the source; use A to audition one lane by itself.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Stem separation failed");
    } finally {
      jobRunningRef.current = false;
      setBusy(false);
    }
  };

  async function togglePlayback(): Promise<void> {
    if (!project) return;
    if (playing) { engine.stop(); setPlaying(false); return; }
    try { await engine.play(project, playhead); setPlaying(true); }
    catch (error) { notify(error instanceof Error ? error.message : "Playback failed"); }
  }

  function splitAtPlayhead(): void {
    if (!activeTrack || !selectedClip) { notify("Select a clip first"); return; }
    const splitAt = snapTime(playhead, project?.bpm ?? 120, snap, 4);
    try {
      const [left, right] = splitClip(selectedClip, splitAt);
      patchProject(draft => {
        const track = draft.tracks.find(item => item.id === activeTrack.id);
        if (track) track.clips = track.clips.flatMap(clip => clip.id === selectedClip.id ? [left, right] : [clip]);
      });
      setSelection(activeTrack.id, [left.id, right.id]);
      notify("Clip split at the playhead");
    } catch (error) { notify(error instanceof Error ? error.message : "Move the playhead inside the selected clip to split it"); }
  }

  function duplicateClipToLane(targetTrackId: string, pitchShift = 0, removeSource = false): void {
    if (!project || !activeTrack || !selectedClip) return;
    const target = project.tracks.find(track => track.id === targetTrackId);
    if (!target) return;
    const copy: Clip = { ...structuredClone(selectedClip), id: uid(), pitchShift: Math.max(-12, Math.min(12, selectedClip.pitchShift + pitchShift)) };
    patchProject(draft => {
      if (removeSource) {
        const source = draft.tracks.find(track => track.id === activeTrack.id);
        if (source) source.clips = source.clips.filter(clip => clip.id !== selectedClip.id);
      }
      draft.tracks.find(track => track.id === targetTrackId)?.clips.push(copy);
    });
    setSelection(targetTrackId, [copy.id]);
    notify(`${removeSource ? "Moved" : "Copied"} clip to ${target.name}`);
  }

  function duplicateSelectedHarmony(semitones: number): void {
    if (!project || !activeTrack || !selectedClip) { notify("Select a vocal clip first"); return; }
    const voiceLanes = project.tracks.filter(track => track.type === "vocals" && !track.name.toLowerCase().startsWith("original"));
    const target = voiceLanes.find(track => track.id !== activeTrack.id && !track.clips.length)
      ?? makeTrack(nextLaneName(project, "vocals"), "vocals");
    const copy: Clip = { ...structuredClone(selectedClip), id: uid(), pitchShift: Math.max(-12, Math.min(12, selectedClip.pitchShift + semitones)) };
    patchProject(draft => {
      if (!draft.tracks.some(track => track.id === target.id)) draft.tracks.push(target);
      draft.tracks.find(track => track.id === target.id)?.clips.push(copy);
    });
    setSelection(target.id, [copy.id]);
    notify(`Pitch-shifted vocal layer created at ${semitones > 0 ? "+" : ""}${semitones} semitones`);
  }

  async function convertSelectedPhraseToInstrument(): Promise<void> {
    if (!project || !activeTrack || !selectedClip) { notify("Select the exact melody phrase you want to re-voice"); return; }
    const targetInstrument = instruments.find(item => item.id === targetInstrumentId);
    if (!targetInstrument) { notify("Choose a target instrument first"); return; }
    let targetTrack = project.tracks.find(track => track.id === copyTargetId && track.type === "melodic");
    try {
      setBusy(true);
      if (!targetTrack) {
        const created = makeTrack(nextLaneName(project, "melodic", targetInstrument), "melodic");
        const nextProject: Project = { ...project, tracks: [...project.tracks, created] };
        // The API validates target_track_id against the persisted project.
        await api.saveProject(nextProject);
        skipNextSaveRef.current = true;
        setProject(nextProject);
        targetTrack = created;
        setCopyTargetId(created.id);
      }
      const isolatedTrack: Track = { ...activeTrack, mute: false, solo: false,
        clips: [{ ...selectedClip, start: 0 }] };
      const isolatedProject: Project = { ...project, tracks: [isolatedTrack], sections: [] };
      // Render only this clip's source range to a temporary WAV. The original
      // clip remains untouched; the worker transcribes and resynthesizes it.
      const blob = await exportProject(isolatedProject, 0, selectedClip.duration);
      const filename = `phrase-${selectedClip.id}.${"wav"}`;
      const sourceAsset = await api.upload(project.id,
        new File([blob], filename, { type: "audio/wav" }), filename, "export");
      const response = await api.melody(project.id, sourceAsset.asset_id, targetInstrument.id,
        project.tonic, targetTrack.id, selectedClip.start);
      setBusy(false);
      notify(`Transcribing phrase and rendering ${targetInstrument.name}…`);
      await runJob(response.job_id, project.id);
      notify(`${targetInstrument.name} phrase rendered on ${targetTrack.name}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Instrument replacement failed");
    } finally { setBusy(false); }
  }

  function addEffect(type: Effect["type"]): void {
    if (!activeTrack) return;
    patchProject(draft => {
      const track = draft.tracks.find(item => item.id === activeTrack.id);
      if (!track) return;
      const current = track.fx.find(effect => effect.type === type);
      if (current) current.enabled = !current.enabled;
      else track.fx.push({ type, enabled: true, parameters: type === "reverb" ? { preset: "Hall", wet: 0.2 }
        : type === "delay" ? { time: "8n", feedback: 0.24 }
        : type === "eq3" ? { low: 0, mid: 0, high: 0 } : { threshold: -18, ratio: 3 } });
    });
  }

  async function toggleRecording(): Promise<void> {
    if (!project || !activeTrack) return;
    if (recording) {
      try {
        const asset = await recorderRef.current?.stop();
        if (!asset) throw new Error("Recording returned no audio");
        const clip = makeClip(asset, recordingStartRef.current);
        const targetId = recordingTrackIdRef.current ?? activeTrack.id;
        const targetName = project.tracks.find(track => track.id === targetId)?.name ?? activeTrack.name;
        patchProject(draft => {
          const track = draft.tracks.find(item => item.id === targetId);
          if (track) { track.clips.push(clip); track.arm = false; }
        });
        setSelection(targetId, [clip.id]);
        notify(`Voice/audio recording added to ${targetName}`);
      } catch (error) { notify(error instanceof Error ? error.message : "Recording failed"); }
      finally { recorderRef.current = null; recordingTrackIdRef.current = null; setRecording(false); }
      return;
    }
    try {
      const recorder = new TrackRecorder();
      recorderRef.current = recorder;
      recordingTrackIdRef.current = activeTrack.id;
      recordingStartRef.current = playhead;
      await recorder.start(project.id, project.bpm, 1, 0, () => undefined, 4,
        () => { if (recorder.currentState === "recording") void toggleRecording(); });
      setRecording(true);
      notify("Recording started. Press Record again to save the take.");
    } catch (error) {
      recorderRef.current?.cancel(); recorderRef.current = null; recordingTrackIdRef.current = null;
      notify(error instanceof Error ? error.message : "Microphone permission was not granted");
    }
  }

  function toggleSolo(trackId: string): void {
    if (!project) return;
    setAuditionTrackId(null);
    const leavingAudition = auditionTrackId !== null;
    patchProject(draft => {
      if (leavingAudition) draft.tracks.forEach(item => { item.solo = false; });
      const track = draft.tracks.find(item => item.id === trackId);
      if (track) track.solo = !track.solo;
    });
  }

  async function auditionTrack(trackId: string): Promise<void> {
    if (!project) return;
    const current = project.tracks.find(track => track.id === trackId);
    if (!current) return;
    const nextAuditionId = auditionTrackId === trackId ? null : trackId;
    setAuditionTrackId(nextAuditionId);
    const auditionProject: Project = structuredClone(project);
    auditionProject.tracks = auditionProject.tracks.map(track => {
      const isTarget = track.id === nextAuditionId;
      const isReference = track.name.toLowerCase().startsWith("original");
      return {
        ...track,
        solo: isTarget,
        // Never sum the full-mix reference with the four separated stems.
        // Selecting Original for audition is the one exception.
        mute: isReference ? (isTarget ? false : (hasSeparatedStems ? true : track.mute)) : track.mute,
      };
    });
    setProject(auditionProject);
    setSelection(trackId, []);
    if (nextAuditionId) {
      // Start Tone inside the click gesture (browser autoplay policy), then the
      // playback effect builds a graph containing only the selected lane.
      try { await engine.ensureReady(); setPlaying(true); }
      catch (error) { notify(error instanceof Error ? error.message : "Could not start audio audition"); }
    }
  }

  function setLoopFromPlayhead(): void {
    if (!project) return;
    if (loop) { setLoop(null); return; }
    const start = Math.floor(playhead / barSeconds) * barSeconds;
    setLoop({ start, end: Math.min(duration, start + barSeconds * 4) });
    notify("Four-bar loop enabled");
  }

  function addChorusOrDrop(): void {
    if (!project) return;
    const startBar = Math.max(0, Math.floor(playhead / barSeconds));
    const section = { id: uid(), kind: selectedSection, startBar, endBar: startBar + 8 };
    patchProject(draft => { draft.sections = [...draft.sections, section].sort((a, b) => a.startBar - b.startBar); });
    notify(`${selectedSection.toUpperCase()} marker added`);
  }

  function handleClipPointerDown(event: ReactPointerEvent<HTMLDivElement>, track: Track, clip: Clip): void {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, input, select")) return;
    event.stopPropagation();
    // Selection happens on the initial press so the inspector responds to a
    // normal click. Pointer capture keeps a later drag attached to this clip.
    setSelection(track.id, [clip.id]);
    dragRef.current = {
      trackId: track.id,
      clipId: clip.id,
      x: event.clientX,
      y: event.clientY,
      start: clip.start,
      pointerId: event.pointerId,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleClipPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || drag.moved) return;
    // A click must never become an accidental snapped move. Require a small
    // intentional movement before changing clip position or destination lane.
    drag.moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 6;
  }

  function handleClipPointerUp(event: ReactPointerEvent<HTMLDivElement>): void {
    event.stopPropagation();
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || !project || drag.pointerId !== event.pointerId || !drag.moved) return;
    const delta = (event.clientX - drag.x) / scale;
    const newStart = snapTime(Math.max(0, drag.start + delta), project.bpm, snap, 4);
    const targetElement = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-lane-id]");
    const targetTrackId = targetElement?.dataset.laneId ?? drag.trackId;
    patchProject(draft => {
      const sourceTrack = draft.tracks.find(track => track.id === drag.trackId);
      const clip = sourceTrack?.clips.find(item => item.id === drag.clipId);
      if (!sourceTrack || !clip) return;
      if (targetTrackId !== drag.trackId) {
        const movedClip = { ...clip, start: newStart };
        sourceTrack.clips = sourceTrack.clips.filter(item => item.id !== clip.id);
        draft.tracks.find(track => track.id === targetTrackId)?.clips.push(movedClip);
      } else {
        clip.start = newStart;
      }
    });
    setSelection(targetTrackId, [drag.clipId]);
  }

  function handleClipPointerCancel(event: ReactPointerEvent<HTMLDivElement>): void {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  }

  function exportWav(): void {
    if (!project) return;
    setBusy(true);
    void exportProject(project, 0, duration).then(blob => {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${project.name.replace(/[^a-z0-9-_]+/gi, "-") || "swarcraft-remix"}.wav`;
      anchor.click();
      URL.revokeObjectURL(url);
      notify("WAV mix exported");
    }).catch(error => notify(error instanceof Error ? error.message : "Export failed"))
      .finally(() => setBusy(false));
  }

  async function exportSeparatedStems(): Promise<void> {
    if (!project || !sourceAssetId || busy) return;
    try {
      setBusy(true);
      const audit = await api.stemAudit(project.id);
      if (audit.status !== "passed" || !audit.assets) throw new Error(audit.error ?? "The four stems are not ready for export");
      const queued = await api.exportEncode({
        project_id: project.id, asset_id: sourceAssetId, format: "stems_zip",
        stems: Object.values(audit.assets),
      });
      notify("Preparing aligned 24-bit WAV stems…");
      const result = await waitForJob(queued.job_id, setJob);
      if (result.status !== "completed") throw new Error(result.error ?? "Stem ZIP export failed");
      const assetId = result.result?.asset_id;
      if (typeof assetId !== "string") throw new Error("The export completed without a downloadable asset");
      const downloaded = await api.downloadAsset(assetId);
      const url = URL.createObjectURL(downloaded.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = downloaded.filename || "swarcraft-stems.zip";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify("Four aligned stem WAV files exported");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Stem export failed");
    } finally { setBusy(false); }
  }

  if (!project) {
    return <main className="remix-loading"><div className="loading-mark">स्व</div><div className="loading-wave"><i/><i/><i/><i/><i/></div><p>Opening your remix session…</p></main>;
  }

  const currentJobLabel = job?.status === "completed" ? "Stems ready" : job?.status === "failed" ? "Processing failed"
    : job?.stage === "separating_audio" ? "Separating four stems on CPU" : job?.stage?.replaceAll("_", " ") ?? "";
  const sourceTrack = project.tracks.find(track => track.name.toLowerCase().startsWith("original"));

  return <main className="remix-shell">
    <header className="remix-topbar">
      <div className="remix-brand"><div className="remix-logo">स्व</div><div><strong>SwarCraft <em>PRO</em></strong><small>INDIAN MUSIC REMIX WORKSTATION</small></div></div>
      <div className="remix-transport">
        <button className="transport-small" title="Return to start" onClick={() => { engine.stop(); setPlaying(false); setPlayhead(0); }}>■</button>
        <button className={`transport-main ${playing ? "is-playing" : ""}`} onClick={() => void togglePlayback()}>{playing ? "Ⅱ" : "▶"}</button>
        <button className={`transport-small ${loop ? "active" : ""}`} title="Four-bar loop" onClick={setLoopFromPlayhead}>↻</button>
        <output>{formatTime(playhead)} <span>/ {formatTime(duration)}</span></output>
      </div>
      <div className="remix-top-controls">
        <label className="bpm-box"><span>BPM</span><input type="number" min={40} max={240} value={project.bpm} onChange={event => patchProject(draft => { draft.bpm = Math.max(40, Math.min(240, Number(event.target.value) || 120)); })}/></label>
        <span className="engine-indicator"><i className={health?.status === "healthy" ? "ok" : ""}/>{saving ? "SAVING" : health?.status === "healthy" ? "ENGINE READY" : "CONNECTING"}</span>
        <button className="export-button" onClick={exportWav} disabled={busy}>Export WAV</button>
      </div>
    </header>

    <aside className="remix-sidebar">
      <section className="sidebar-section song-section">
        <div className="section-heading"><div><span className="kicker">SESSION</span><h2>{project.name}</h2></div><span className="session-live">LOCAL</span></div>
        <button className="import-card" onClick={() => sourceFileRef.current?.click()} disabled={busy}>
          <span className="import-icon">↑</span><strong>{sourceAssetId ? "Replace source song" : "Import a song"}</strong>
          <small>MP3 · WAV · FLAC · M4A · AAC · OGG</small>
          <span className="import-foot">Your original stays in a muted reference lane after separation</span>
        </button>
        <input ref={sourceFileRef} className="hidden-file" type="file" accept="audio/*,.m4a,.flac,.mp3,.wav" onChange={event => {
          const file = event.target.files?.[0]; if (file) void uploadSong(file); event.currentTarget.value = "";
        }}/>
        {sourceAssetId ? <div className="source-summary"><span className="source-pulse"/><div><b>Source loaded</b><small>{sourceTrack?.clips[0] ? formatTime(sourceTrack.clips[0].duration) : "Audio reference"}</small></div></div> : null}
      </section>

      <section className="sidebar-section separation-section">
        <div className="section-heading"><div><span className="kicker">AI STEMS</span><h3>Separate the song</h3></div><span className="chip">4 outputs</span></div>
        <p>Vocals, percussion, bass and a mixed instrument residual. All four stems together reconstruct the source; audition one lane to hear its separated part.</p>
        <small className="separation-note">This is broad 4-stem separation, not one file per instrument. Sitar, bansuri and other instruments can overlap in “Other”.</small>
        <div className="quality-control"><label htmlFor="separation-quality">Separation quality</label><select id="separation-quality" value={quality} onChange={event => setQuality(event.target.value as "fast" | "best")}>
          <option value="fast">Fast · HTDemucs</option><option value="best">Best · two-stage</option>
        </select></div>
        <button className="separate-button" onClick={() => void separate()} disabled={!sourceAssetId || busy}>
          {busy ? <><span className="button-spinner"/> Processing…</> : hasSeparatedStems ? "Regenerate stems" : "Separate into 4 stems"}
        </button>
        {job && job.status !== "completed" ? <div className="job-progress-card">
          <div className="job-progress-title"><span className="job-spinner"/><strong>{currentJobLabel}</strong><span>{job.status === "failed" ? "!" : "…"}</span></div>
          <div className="job-progress-track"><i style={{ width: `${Math.max(7, Math.min(100, job.progress))}%` }}/></div>
          <small>{job.status === "failed" ? job.error : "The stage indicator updates during model loading, separation, validation and file attachment. CPU chunk percentages are not available from this model wrapper."}</small>
        </div> : null}
        {hasSeparatedStems ? <div className={`stem-success ${stemAudit?.status === "failed" ? "stem-audit-failed" : ""}`}>
          <span>{stemAudit?.status === "failed" ? "!" : stemAudit?.status === "checking" ? "…" : "✓"}</span><div>
            <b>{stemAudit?.status === "passed" ? "Four stems · signal audit passed" : stemAudit?.status === "failed" ? "Stem audit needs attention" : "Four stems attached · checking audio"}</b>
            <small>{stemAudit?.error ?? stemAudit?.note ?? "The four stems play together to reconstruct the source. Use A on one lane to hear only that stem."}</small>
          </div></div> : null}
        {hasSeparatedStems && stemAuditionRows.length ? <div className="stem-audition-panel">
          <div className="stem-audition-heading"><b>Hear one stem by itself</b><span>{auditionTrackId ? "ISOLATED" : "FULL MIX"}</span></div>
          <p>The four stems together reconstruct the song. Choose one below to mute the others temporarily.</p>
          <div className="stem-audition-grid">
            {stemAuditionRows.map(item => <button key={item.key}
              className={auditionTrackId === item.track.id ? "stem-audition-choice active" : "stem-audition-choice"}
              title={`Audition ${item.label} alone`}
              onClick={() => void auditionTrack(item.track.id)}>
              <span>{item.label}</span><small>{item.hint}</small><i>{auditionTrackId === item.track.id ? "NOW PLAYING" : "LISTEN ALONE"}</i>
            </button>)}
          </div>
          <button className="stem-full-mix-button" disabled={!auditionTrackId}
            onClick={() => {
              setAuditionTrackId(null);
              const restored: Project = structuredClone(project);
              restored.tracks = restored.tracks.map(track => ({
                ...track,
                solo: false,
                mute: track.name.toLowerCase().startsWith("original") ? true : track.mute,
              }));
              setProject(restored);
              notify("Full separated-stem mix restored. The Original reference remains muted.");
            }}>↗ Restore full stem mix</button>
        </div> : null}
        {hasSeparatedStems ? <button className="secondary-action full-width stem-export-button" onClick={() => void exportSeparatedStems()} disabled={busy || stemAudit?.status === "checking" || stemAudit?.status === "failed"}>
          ↓ Download four aligned stems (ZIP)
        </button> : null}
      </section>

      <section className="sidebar-section lanes-section">
        <div className="section-heading"><div><span className="kicker">ARRANGEMENT</span><h3>Add an independent slot</h3></div></div>
        <div className="lane-instrument-pickers">
          <label>Melody instrument<select value={selectedInstrumentId} onChange={event => setSelectedInstrumentId(event.target.value)}>
            {instruments.filter(item => item.type === "melodic").map(item => <option key={item.id} value={item.id}>{item.name}{item.stand_in ? " · stand-in" : ""}</option>)}
          </select></label>
          <button type="button" className="selected-instrument-add" onClick={() => addLane("melodic")}>
            ＋ Add {selectedInstrument?.name ?? "selected instrument"} slot
          </button>
          <label>Percussion slot<select value={selectedPercussionId} onChange={event => setSelectedPercussionId(event.target.value)}>
            {instruments.filter(item => item.type === "percussion").map(item => <option key={item.id} value={item.id}>{item.name}{item.stand_in ? " · stand-in" : ""}</option>)}
          </select></label>
          <label>Drone slot<select value={selectedDroneId} onChange={event => setSelectedDroneId(event.target.value)}>
            {instruments.filter(item => item.type === "drone" || item.type === "pad").map(item => <option key={item.id} value={item.id}>{item.name}{item.stand_in ? " · stand-in" : ""}</option>)}
          </select></label>
        </div>
        <div className="lane-add-list">
          {CATEGORY_META.map(category => <button className="lane-add-button" key={category.type} onClick={() => addLane(category.type)}>
            <span className="category-symbol" style={{ color: TRACK_COLORS[category.type] }}>{category.icon}</span>
            <span><b>{category.title}</b><small>{category.hint}</small></span><i>＋</i>
          </button>)}
        </div>
      </section>
      <section className="sidebar-section instrument-section">
        <div className="section-heading"><div><span className="kicker">INSTRUMENT SWAP</span><h3>Re-voice a melody phrase</h3></div></div>
        <label className="compact-label" htmlFor="target-instrument">Render selected phrase as</label>
        <select id="target-instrument" className="wide-select" value={targetInstrumentId} onChange={event => setTargetInstrumentId(event.target.value)}>
          {instruments.filter(item => item.type === "melodic").map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <select className="wide-select second-select" aria-label="Target melody lane" value={copyTargetId} onChange={event => setCopyTargetId(event.target.value)}>
          <option value="">Create a new {instruments.find(item => item.id === targetInstrumentId)?.name ?? "instrument"} slot</option>
          {project.tracks.filter(track => track.type === "melodic").map(track => <option key={track.id} value={track.id}>{track.name}</option>)}
        </select>
        <button className="secondary-action full-width" disabled={!selectedClip || busy} onClick={() => void convertSelectedPhraseToInstrument()}>
          ♫ Convert selected phrase
        </button>
        <small className="subtle-note">Works best on a clean, isolated melody phrase. It transcribes notes and resynthesizes them with the selected SoundFont instrument; it does not extract a single instrument from a full mix.</small>
      </section>
    </aside>

    <section className="remix-main">
      <div className="arrangement-header">
        <div><span className="kicker">ARRANGEMENT VIEW</span><h1>Remix timeline</h1><p>Move, split, duplicate and replace phrases across any lane.</p></div>
        <div className="arrangement-tools">
          <button onClick={splitAtPlayhead} disabled={!selectedClip}>✂ Split</button>
          <button onClick={() => selectedClip && duplicateSelectedHarmony(3)} disabled={!selectedClip || activeTrack?.type !== "vocals"}>＋ High-pitch double</button>
          <button onClick={() => selectedClip && duplicateSelectedHarmony(-3)} disabled={!selectedClip || activeTrack?.type !== "vocals"}>＋ Low-pitch double</button>
          <select aria-label="Timeline snap" value={snap} onChange={event => setSnap(event.target.value as "bar" | "beat" | "quarter" | "off")}>
            <option value="bar">Bar snap</option><option value="beat">Beat snap</option><option value="quarter">Quarter snap</option><option value="off">Snap off</option>
          </select>
          <label className="zoom-control">Zoom<input type="range" min="0.45" max="2.6" step="0.05" value={zoom} onChange={event => setZoom(Number(event.target.value))}/></label>
        </div>
      </div>

      <div className="timeline-toolbar">
        <div className="timeline-key"><span className="key-dot" style={{ background: TRACK_COLORS.vocals }}/> Voices
          <span className="key-dot" style={{ background: TRACK_COLORS.melodic }}/> Melody
          <span className="key-dot" style={{ background: TRACK_COLORS.percussion }}/> Percussion
          <span className="key-dot" style={{ background: TRACK_COLORS.bass }}/> Bass
          <span className="audition-legend"><b>A</b> hear one lane alone</span>
        </div>
        <div className="drop-marker-tools"><span className="kicker">SECTION MARKER</span>
          <select value={selectedSection} onChange={event => setSelectedSection(event.target.value as typeof selectedSection)}>
            <option value="intro">Intro</option><option value="verse">Verse</option><option value="chorus">Chorus</option><option value="bridge">Bridge</option><option value="outro">Outro</option>
          </select><button onClick={addChorusOrDrop}>＋ Add marker</button>
        </div>
      </div>

      <div className="timeline-viewport">
        <div className="timeline-content" style={{ width: `${totalWidth}px` }}>
          <div className="timeline-ruler">
            <div className="lane-label ruler-label">TRACK / SLOT</div>
            <div className="ruler-measure" style={{ width: `${duration * scale}px` }}>
              {rulerTicks.map(tick => <div className="ruler-tick" key={tick.bar} style={{ left: `${tick.left}px` }}><i/><span>{tick.bar}</span></div>)}
            </div>
          </div>
          <div className="lane-stack">
            {project.sections.map(section => <div key={section.id} className={`section-marker section-${section.kind}`}
              style={{ left: `${section.startBar * barSeconds * scale + 236}px`, width: `${(section.endBar - section.startBar) * barSeconds * scale}px` }}>{section.kind}</div>)}
            <div className="playhead" style={{ left: `${236 + playhead * scale}px` }} onPointerDown={event => {
              const rect = event.currentTarget.parentElement?.getBoundingClientRect();
              if (rect) setPlayhead(Math.max(0, (event.clientX - rect.left - 236) / scale));
            }}><span/></div>
            {project.tracks.map(track => <motion.div layout key={track.id} className={`lane-row ${selectedTrackId === track.id ? "lane-selected" : ""}`}>
              <div className="lane-label" onClick={() => setSelection(track.id, [])}>
                <span className="lane-color" style={{ background: TRACK_COLORS[track.type] }}/>
                <div className="lane-title"><b>{track.name}</b><small>{track.name.toLowerCase().startsWith("original") ? "REFERENCE MIX" : track.type.toUpperCase()}</small></div>
                <div className="lane-switches">
                  <button title="Mute lane" className={track.mute ? "lit" : ""} onClick={event => { event.stopPropagation(); changeTrack(track.id, { mute: !track.mute }); }}>M</button>
                  <button title="Solo lane (can combine multiple lanes)" className={track.solo ? "solo-lit" : ""} onClick={event => { event.stopPropagation(); toggleSolo(track.id); }}>S</button>
                  <button title="Audition only this lane (A). Click again to restore the full stem mix." aria-label={`Audition ${track.name} alone`} className={auditionTrackId === track.id ? "audition-lit" : "audition-button"} onClick={event => { event.stopPropagation(); void auditionTrack(track.id); }}>A</button>
                  <button title="Arm for recording" className={track.arm ? "record-lit" : ""} onClick={event => { event.stopPropagation(); changeTrack(track.id, { arm: !track.arm }); }}>R</button>
                </div>
              </div>
              <div className="lane-track" data-lane-id={track.id} style={{ width: `${duration * scale}px` }}
                onClick={() => setSelection(track.id, [])}
                onDoubleClick={event => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setPlayhead(Math.max(0, (event.clientX - rect.left) / scale));
                }}>
                {track.clips.map(clip => <div key={clip.id} data-testid="timeline-clip" data-clip-id={clip.id}
                  role="button" tabIndex={0} aria-label={`Select ${track.name} clip`}
                  className={`timeline-clip ${selectedClipIds.includes(clip.id) && selectedTrackId === track.id ? "clip-selected" : ""} ${clip.muted ? "clip-muted" : ""}`}
                  style={{ left: `${clip.start * scale}px`, width: `${Math.max(28, clip.duration * scale)}px`, borderColor: TRACK_COLORS[track.type], background: `linear-gradient(145deg, ${TRACK_COLORS[track.type]}36, ${TRACK_COLORS[track.type]}12)` }}
                  onClick={event => { event.stopPropagation(); setSelection(track.id, [clip.id]); }}
                  onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelection(track.id, [clip.id]); } }}
                  onPointerDown={event => handleClipPointerDown(event, track, clip)}
                  onPointerMove={handleClipPointerMove}
                  onPointerUp={handleClipPointerUp}
                  onPointerCancel={handleClipPointerCancel}>
                  <Waveform assetId={clip.assetId} color={TRACK_COLORS[track.type]}/>
                  <span className="clip-name">{clip.midi ? `♫ ${clip.midi.instrumentId}` : track.name}{clip.pitchShift ? ` · ${clip.pitchShift > 0 ? "+" : ""}${clip.pitchShift} st` : ""}</span>
                  <span className="clip-trim-left"/><span className="clip-trim-right"/>
                </div>)}
              </div>
            </motion.div>)}
          </div>
        </div>
      </div>

      <div className="timeline-statusbar">
        <div><span className="status-led"/><b>{project.tracks.length} lanes</b><span>·</span><span>{project.tracks.reduce((sum, track) => sum + track.clips.length, 0)} clips</span><span>·</span><span>{project.bpm.toFixed(1)} BPM</span></div>
        <div><button onClick={() => void toggleRecording()} className={recording ? "record-button active" : "record-button"}>{recording ? "■ Stop take" : "● Record on armed lane"}</button><button onClick={() => setShowMixer(value => !value)}>{showMixer ? "Hide mixer" : "Show mixer"}</button></div>
      </div>

      {showMixer ? <div className="mixer-dock">
        <div className="mixer-dock-heading"><div><span className="kicker">CHANNEL MIXER</span><h3>Balance every slot</h3></div><button onClick={() => setEffectsOpen(value => !value)}>{effectsOpen ? "Hide effects" : "Track effects"}</button></div>
        <div className="mixer-strip-row">
          {project.tracks.map(track => <div className={`mixer-strip ${track.mute ? "mixer-muted" : ""}`} key={track.id} onClick={() => setSelection(track.id, [])}>
            <div className="mixer-strip-title"><i style={{ background: TRACK_COLORS[track.type] }}/><b>{track.name}</b></div>
            <div className="mixer-meter"><span style={{ height: `${(liveMeters[track.id]?.[0] ?? 0) * 100}%` }}/><span style={{ height: `${(liveMeters[track.id]?.[1] ?? 0) * 100}%` }}/></div>
            <input aria-label={`${track.name} volume`} className="mixer-volume" type="range" min="-36" max="6" step="0.5" value={track.gainDb} onChange={event => changeTrack(track.id, { gainDb: Number(event.target.value) })}/>
            <div className="mixer-strip-bottom"><span>{track.gainDb.toFixed(1)} dB</span><button className={track.mute ? "lit" : ""} onClick={event => { event.stopPropagation(); changeTrack(track.id, { mute: !track.mute }); }}>M</button><button className={track.solo ? "solo-lit" : ""} onClick={event => { event.stopPropagation(); toggleSolo(track.id); }}>S</button></div>
          </div>)}
        </div>
        {effectsOpen ? <div className="effects-drawer"><span>Effects for {activeTrack?.name ?? "selected lane"}</span>
          <button onClick={() => addEffect("eq3")}>EQ / filter tone</button><button onClick={() => addEffect("delay")}>Echo / delay</button><button onClick={() => addEffect("reverb")}>Reverb</button><button onClick={() => addEffect("compressor")}>Compressor</button>
          {activeTrack?.fx.map(effect => <span className={effect.enabled ? "fx-active" : ""} key={effect.type}>{effect.type.toUpperCase()} {effect.enabled ? "ON" : "OFF"}</span>)}
        </div> : null}
      </div> : null}
    </section>

    <aside className="remix-inspector">
      <div className="inspector-block"><span className="kicker">CLIP INSPECTOR</span>
        {selectedClip && activeTrack ? <>
          <h2>{activeTrack.name}</h2><p className="inspector-subtitle">{selectedClip.midi ? "Rendered MIDI phrase" : "Audio region"}</p>
          <div className="inspector-stats"><div><small>START</small><b>{formatTime(selectedClip.start)}</b></div><div><small>LENGTH</small><b>{formatTime(selectedClip.duration)}</b></div></div>
          <label className="inspector-label">Clip gain <b>{selectedClip.gainDb.toFixed(1)} dB</b><input type="range" min="-36" max="6" step="0.5" value={selectedClip.gainDb} onChange={event => changeClip(activeTrack.id, selectedClip.id, { gainDb: Number(event.target.value) })}/></label>
          <label className="inspector-label">Pitch shift <b>{selectedClip.pitchShift > 0 ? "+" : ""}{selectedClip.pitchShift} st</b><input type="range" min="-12" max="12" step="1" value={selectedClip.pitchShift} onChange={event => changeClip(activeTrack.id, selectedClip.id, { pitchShift: Number(event.target.value) })}/></label>
          <label className="inspector-label">Fade in <b>{selectedClip.fadeIn.toFixed(2)} s</b><input type="range" min="0" max={selectedClip.duration} step="0.05" value={selectedClip.fadeIn} onChange={event => changeClip(activeTrack.id, selectedClip.id, setFade(selectedClip, "head", Number(event.target.value)))}/></label>
          <label className="inspector-label">Fade out <b>{selectedClip.fadeOut.toFixed(2)} s</b><input type="range" min="0" max={selectedClip.duration} step="0.05" value={selectedClip.fadeOut} onChange={event => changeClip(activeTrack.id, selectedClip.id, setFade(selectedClip, "tail", Number(event.target.value)))}/></label>
          <div className="inspector-actions"><button onClick={() => changeClip(activeTrack.id, selectedClip.id, { muted: !selectedClip.muted })}>{selectedClip.muted ? "Unmute clip" : "Mute clip"}</button><button onClick={() => {
            patchProject(draft => { const track = draft.tracks.find(item => item.id === activeTrack.id); if (track) track.clips = track.clips.filter(clip => clip.id !== selectedClip.id); });
            setSelection(activeTrack.id, []);
          }}>Delete</button></div>
          <div className="copy-to-lane"><label htmlFor="copy-target">Copy / move phrase to another slot</label>
            <select id="copy-target" value={copyTargetId} onChange={event => setCopyTargetId(event.target.value)}><option value="">Choose a slot…</option>
              {project.tracks.filter(track => track.id !== activeTrack.id).map(track => <option key={track.id} value={track.id}>{track.name}</option>)}</select>
            <div><button disabled={!copyTargetId} onClick={() => duplicateClipToLane(copyTargetId, 0, false)}>Copy</button><button disabled={!copyTargetId} onClick={() => duplicateClipToLane(copyTargetId, 0, true)}>Move</button></div>
          </div>
        </> : <div className="empty-inspector"><span>⌁</span><b>Select a clip</b><p>Choose any phrase to split, move, pitch-shift, fade, duplicate or re-voice it.</p></div>}
      </div>
      <div className="inspector-block lane-inspector"><span className="kicker">LANE CONTROLS</span>
        {activeTrack ? <><h3>{activeTrack.name}</h3>
          <label className="inspector-label">Slot name<input className="slot-name-input" type="text" value={activeTrack.name} maxLength={48} onChange={event => changeTrack(activeTrack.id, { name: event.target.value })}/></label>
          <label className="inspector-label">Volume <b>{activeTrack.gainDb.toFixed(1)} dB</b><input type="range" min="-36" max="6" step="0.5" value={activeTrack.gainDb} onChange={event => changeTrack(activeTrack.id, { gainDb: Number(event.target.value) })}/></label>
          <label className="inspector-label">Pan <b>{activeTrack.pan.toFixed(2)}</b><input type="range" min="-1" max="1" step="0.01" value={activeTrack.pan} onChange={event => changeTrack(activeTrack.id, { pan: Number(event.target.value) })}/></label>
          <button className="secondary-action full-width" onClick={() => laneFileRef.current?.click()}>＋ Add audio at playhead</button>
          <input ref={laneFileRef} className="hidden-file" type="file" accept="audio/*" onChange={event => { const file = event.target.files?.[0]; if (file) void addAudioToLane(file); event.currentTarget.value = ""; }}/>
          <button className="secondary-action full-width replace-region-button" disabled={!selectedClip || busy} onClick={() => replaceFileRef.current?.click()}>⇄ Replace selected region audio</button>
          <input ref={replaceFileRef} className="hidden-file" type="file" accept="audio/*" onChange={event => { const file = event.target.files?.[0]; if (file) void replaceSelectedClipAudio(file); event.currentTarget.value = ""; }}/>
          <button className="secondary-action full-width record-lane-button" onClick={() => { if (!activeTrack.arm) changeTrack(activeTrack.id, { arm: true }); void toggleRecording(); }}>{recording ? "Stop and save take" : "Record a take on this lane"}</button>
          <button className="secondary-action full-width remove-slot-button" disabled={activeTrack.name.toLowerCase().startsWith("original")} onClick={() => {
            if (activeTrack.name.toLowerCase().startsWith("original")) return;
            if (activeTrack.clips.length && !window.confirm(`Remove ${activeTrack.name} and all clips on this slot? The imported audio files remain in the project library.`)) return;
            const nextTrack = project.tracks.find(track => track.id !== activeTrack.id);
            patchProject(draft => { draft.tracks = draft.tracks.filter(track => track.id !== activeTrack.id); });
            setSelection(nextTrack?.id ?? null, []);
            notify(`${activeTrack.name} slot removed`);
          }}>Remove this slot</button>
          <small className="subtle-note">Import or record additional singers and takes here. High/low doubles are pitch-shifted copies, not generated new performances.</small>
        </> : null}
      </div>
      <div className="inspector-footer"><span className="engine-led"/>{health?.status === "healthy" ? "Audio engine ready" : "Connecting to audio engine"}<small>{memoryBytes ? `${Math.round(memoryBytes / 1048576)} MB decoded` : "Decode on demand"}{audioMemoryWarning() ? " · Memory high" : ""}</small></div>
    </aside>

    <footer className="remix-footer"><span>SWARCRAFT PRO <i>·</i> REMIX SESSION</span><span>{job?.status === "completed" ? "STEMS VERIFIED AND ATTACHED" : job?.status === "failed" ? "PROCESSING ERROR" : "NON-DESTRUCTIVE ARRANGEMENT"}</span><span>{saving ? "Saving…" : "Autosaved"}</span></footer>
    <AnimatePresence>{toast ? <motion.div className="remix-toast" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }}>{toast}</motion.div> : null}</AnimatePresence>
  </main>;
}
