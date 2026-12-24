"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, PointerEvent } from "react";
import { api, waitForJob } from "@/lib/api";
import { AudioEngine } from "@/lib/audio-engine";
import { Waveform } from "@/components/waveform";
import { MasterSpectrum } from "@/components/master-spectrum";
import { SwarCraftIntro, SwarCraftMark } from "@/components/swarcraft-brand";
import { createEmptyProject, createSoundboardTracks } from "@/lib/types";
import type { Asset, Clip, DeckId, Instrument, JobStatus, Project, SlotCategory, Soundboard, Taal, Track } from "@/lib/types";

const CATEGORY_ORDER: SlotCategory[] = ["vocals", "melodic", "percussion", "bass"];
const CATEGORY_META: Record<SlotCategory, { label: string; icon: string; color: string; glow: string }> = {
  vocals: { label: "VOCALS", icon: "◉", color: "#B28CFF", glow: "rgba(178,140,255,.32)" },
  melodic: { label: "INSTRUMENTS", icon: "✧", color: "#54C8FF", glow: "rgba(84,200,255,.29)" },
  percussion: { label: "PERCUSSION", icon: "◈", color: "#FF65C5", glow: "rgba(255,101,197,.27)" },
  bass: { label: "BASS", icon: "⌁", color: "#8A9BFF", glow: "rgba(138,155,255,.28)" },
};
const SLOT_COUNTS: Record<SlotCategory, number> = { vocals: 8, melodic: 4, percussion: 3, bass: 1 };
const TAAL_CYCLES: Record<string, number> = { teentaal: 16, keherva: 8, dadra: 6, rupak: 7, jhaptaal: 10, ektaal: 12, adi: 8 };

type ClipboardClip = { category: SlotCategory; clip: Clip };
type DragState = { trackId: string; clipId: string; startX: number; startTime: number; moved: boolean };

function uid(): string { return crypto.randomUUID(); }
function safeName(value: string | undefined, fallback: string): string { return value?.trim() || fallback; }
function formatTime(seconds: number): string {
  const value = Math.max(0, seconds);
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}
function newClip(asset: Asset, start: number): Clip {
  return { id: uid(), assetId: asset.asset_id, start: Math.max(0, start), offset: 0, duration: Math.max(.01, asset.duration), gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null };
}
function makeReferenceTrack(deckId: DeckId, clips: Clip[] = []): Track {
  return { id: uid(), name: `${deckId} · Original reference`, type: "other", deckId, isReference: true, gainDb: 0, pan: 0, mute: true, solo: false, arm: false, fx: [], clips };
}
function makeBoardDefaults(raw?: Soundboard[]): Soundboard[] {
  const base = createEmptyProject("defaults").soundboards ?? [];
  return (["A", "B"] as DeckId[]).map(id => {
    const found = raw?.find(item => item.id === id);
    const fallback = base.find(item => item.id === id)!;
    return { ...fallback, ...(found ?? {}), id };
  });
}

/** Migrate legacy, free-form tracks into the fixed 16-slot-per-deck model without discarding clips. */
function normaliseProject(raw: Project): Project {
  const shell = createEmptyProject(raw.id, safeName(raw.name, "Untitled Cover Session"));
  const boards = makeBoardDefaults(raw.soundboards);
  const tracks = [...createSoundboardTracks("A"), ...createSoundboardTracks("B")];
  const references: Record<DeckId, Clip[]> = { A: [], B: [] };
  const occupied = new Map<string, Track>();
  const key = (deck: DeckId, category: SlotCategory, index: number) => `${deck}:${category}:${index}`;
  for (const track of tracks) occupied.set(key(track.deckId ?? "A", track.slotCategory!, track.slotIndex ?? 0), track);

  const chooseSlot = (deck: DeckId, category: SlotCategory, preferred?: number): Track => {
    const count = SLOT_COUNTS[category];
    const start = preferred !== undefined && preferred >= 0 && preferred < count ? preferred : 0;
    const ordered = [...Array(count)].map((_, index) => (start + index) % count);
    const index = ordered.find(candidate => !(occupied.get(key(deck, category, candidate))?.clips.length));
    return occupied.get(key(deck, category, index ?? start))!;
  };

  for (const legacy of raw.tracks ?? []) {
    const deck = legacy.deckId ?? "A";
    if (legacy.isReference || (!legacy.slotCategory && legacy.name.toLowerCase().includes("original") && legacy.clips.length)) {
      references[deck].push(...legacy.clips.map(clip => structuredClone(clip)));
      if (!boards.find(board => board.id === deck)?.sourceAssetId && legacy.clips[0]) {
        const board = boards.find(item => item.id === deck);
        if (board) board.sourceAssetId = legacy.clips[0].assetId;
      }
      continue;
    }

    let category: SlotCategory;
    let preferred: number | undefined;
    if (legacy.slotCategory) {
      category = legacy.slotCategory;
      preferred = legacy.slotIndex;
    } else if (legacy.type === "vocals" || legacy.type === "recording") {
      category = "vocals";
    } else if (legacy.type === "percussion") {
      category = "percussion";
      preferred = /tabla|teentaal|dholak|mridangam/i.test(legacy.name) ? 1 : 0;
    } else if (legacy.type === "bass") {
      category = "bass";
    } else {
      category = "melodic";
      preferred = /drone|tanpura/i.test(legacy.name) ? 3 : undefined;
    }
    const target = chooseSlot(deck, category, preferred);
    // Preserve the first legacy ID for stable clip references and future worker targets.
    if (!target.clips.length && legacy.clips.length) target.id = legacy.id;
    target.clips.push(...legacy.clips.map(clip => structuredClone(clip)));
    target.gainDb = Number(legacy.gainDb ?? target.gainDb);
    target.pan = Number(legacy.pan ?? target.pan);
    target.mute = category === "vocals" && /original/i.test(legacy.name) ? true : Boolean(legacy.mute);
    target.fx = structuredClone(legacy.fx ?? []);
    if (legacy.instrumentId) target.instrumentId = legacy.instrumentId;
    if (legacy.name && !target.name.startsWith("Original")) target.name = legacy.name;
  }

  for (const board of boards) {
    if (board.sourceAssetId && references[board.id].length === 0) {
      // Older projects can carry the source only in soundboard metadata; the hidden reference
      // is created only when the clip is actually present, avoiding a fabricated asset record.
    }
  }
  const referenceTracks = (["A", "B"] as DeckId[])
    .filter(deck => references[deck].length > 0)
    .map(deck => makeReferenceTrack(deck, references[deck]));
  const next: Project = {
    ...shell,
    ...raw,
    name: safeName(raw.name, "Untitled Cover Session"),
    soundboards: boards,
    crossfader: Math.max(-1, Math.min(1, Number(raw.crossfader ?? 0))),
    tracks: [...tracks, ...referenceTracks],
    sections: structuredClone(raw.sections ?? []),
  };
  // Existing new-format slot records may have been present before the migration. Merge them
  // into our fixed slots while retaining their metadata and their exact clip arrays.
  for (const board of boards) {
    const saved = (raw.tracks ?? []).filter(track => track.deckId === board.id && track.slotCategory && track.slotIndex !== undefined);
    for (const old of saved) {
      const slot = next.tracks.find(track => track.deckId === board.id && track.slotCategory === old.slotCategory && track.slotIndex === old.slotIndex);
      if (!slot) continue;
      slot.id = old.id;
      slot.name = old.name;
      slot.instrumentId = old.instrumentId ?? slot.instrumentId;
      slot.gainDb = old.gainDb;
      slot.pan = old.pan;
      slot.mute = old.mute;
      slot.solo = old.solo;
      slot.fx = structuredClone(old.fx ?? []);
      slot.clips = structuredClone(old.clips ?? []);
    }
  }
  return next;
}

function slotLabel(track: Track): string {
  const category = track.slotCategory;
  const index = track.slotIndex ?? 0;
  if (category === "vocals") return index === 0 ? "Original Vocal" : `Vocal ${index + 1}`;
  if (category === "melodic") return index === 0 ? "Original Instrument Mix" : (track.name || `Instrument ${index + 1}`);
  if (category === "percussion") return index === 0 ? "Original Percussion" : (track.name || `Percussion ${index + 1}`);
  return "Original Bass";
}

export function StudioWorkspace() {
  const [project, setProject] = useState<Project | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeDeck, setActiveDeck] = useState<DeckId>("A");
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [deckPlayheads, setDeckPlayheads] = useState<Record<DeckId, number>>({ A: 0, B: 0 });
  const [deckPlaying, setDeckPlaying] = useState<Record<DeckId, boolean>>({ A: false, B: false });
  const [busy, setBusy] = useState(false);
  const [busyDeck, setBusyDeck] = useState<DeckId | null>(null);
  const [importing, setImporting] = useState(false);
  const [rangeStart, setRangeStart] = useState(0);
  const [rangeEnd, setRangeEnd] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [job, setJob] = useState<JobStatus | null>(null);
  const [stemAudit, setStemAudit] = useState<{ status: string; note?: string; error?: string } | null>(null);
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [taals, setTaals] = useState<Taal[]>([]);
  const [quality, setQuality] = useState<"fast" | "best">("fast");
  const [zoom, setZoom] = useState(4.1);
  const [clipboard, setClipboard] = useState<ClipboardClip | null>(null);
  const [targetVocalIndex, setTargetVocalIndex] = useState(1);
  const [targetInstrumentIndex, setTargetInstrumentIndex] = useState(1);
  const [targetInstrumentId, setTargetInstrumentId] = useState("bansuri");
  const [targetPercussionIndex, setTargetPercussionIndex] = useState(1);
  const [targetPercussionId, setTargetPercussionId] = useState("tabla");
  const [percussionRangeStart, setPercussionRangeStart] = useState(0);
  const [percussionRangeEnd, setPercussionRangeEnd] = useState(8);
  const [previewingTaalId, setPreviewingTaalId] = useState<string | null>(null);
  const [mixerOpen, setMixerOpen] = useState(false);
  const [booting, setBooting] = useState(true);
  const [showSonicIntro, setShowSonicIntro] = useState(false);
  const [sonicIntroKey, setSonicIntroKey] = useState(0);
  const [showSourceReference, setShowSourceReference] = useState(false);
  const projectId = project?.id;
  const projectName = project?.name;

  const sourceInputRef = useRef<HTMLInputElement>(null);
  const laneInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const taalPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const taalPreviewUrlRef = useRef<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const engine = useMemo(() => new AudioEngine(), []);
  const jobRunningRef = useRef(false);
  const projectRef = useRef<Project | null>(null);
  const deckPlayheadsRef = useRef<Record<DeckId, number>>({ A: 0, B: 0 });
  const previousDeckGraphKeysRef = useRef<Record<DeckId, string | null>>({ A: null, B: null });
  const suppressSaveRef = useRef(false);
  const sonicIntroCheckedRef = useRef(false);

  const closeSonicIntro = useCallback(() => setShowSonicIntro(false), []);
  const replaySonicIntro = useCallback(() => {
    setSonicIntroKey((value) => value + 1);
    setShowSonicIntro(true);
  }, []);

  const playhead = deckPlayheads[activeDeck];

  useEffect(() => { projectRef.current = project; }, [project]);
  useEffect(() => { deckPlayheadsRef.current = deckPlayheads; }, [deckPlayheads]);
  useEffect(() => {
    if (!projectId) return;
    setProjects(current => current.map(item => item.id === projectId
      ? { ...item, name: projectName ?? item.name }
      : item));
  }, [projectId, projectName]);
  const notify = useCallback((text: string) => {
    setMessage(text);
    window.setTimeout(() => setMessage(current => current === text ? "" : current), 4400);
  }, []);

  const updateProject = useCallback((mutate: (draft: Project) => void) => {
    setProject(current => {
      if (!current) return current;
      const draft = structuredClone(current);
      mutate(draft);
      return draft;
    });
  }, []);

  const refreshProject = useCallback(async (projectId: string): Promise<Project> => {
    const fresh = normaliseProject(await api.getProject(projectId));
    suppressSaveRef.current = true;
    setProject(fresh);
    return fresh;
  }, []);

  useEffect(() => {
    let alive = true;
    const boot = async (): Promise<void> => {
      try {
        const [savedProjects, instrumentResult, taalResult] = await Promise.all([api.listProjects(), api.instruments(), api.taals()]);
        if (!alive) return;
        setProjects(savedProjects);
        setInstruments(instrumentResult.instruments);
        setTaals(taalResult.taals);
        if (instrumentResult.instruments.some(item => item.id === "bansuri")) setTargetInstrumentId("bansuri");
        if (instrumentResult.instruments.some(item => item.id === "tabla")) setTargetPercussionId("tabla");
        let initial: Project;
        if (savedProjects.length) initial = normaliseProject(savedProjects[0]);
        else {
          const created = await api.createProject("Untitled Cover Session");
          initial = createEmptyProject(created.id, created.name);
          setProjects([initial]);
        }
        await api.saveProject(initial);
        if (alive) {
          suppressSaveRef.current = true;
          setProject(initial);
          setSelectedTrackId(initial.tracks.find(track => track.deckId === "A" && track.slotCategory === "vocals")?.id ?? null);
        }
      } catch (error) {
        if (alive) notify(error instanceof Error ? error.message : "SwarCraft could not load your project");
      } finally { if (alive) setBooting(false); }
    };
    void boot();
    return () => { alive = false; engine.dispose(); };
  }, [engine, notify]);

  // Show the brand reveal once per browser tab after the studio has loaded.
  // Clicking the brand mark in the header replays it on demand.
  useEffect(() => {
    if (booting || !project || sonicIntroCheckedRef.current) return;
    sonicIntroCheckedRef.current = true;
    let alreadySeen = false;
    try {
      alreadySeen = window.sessionStorage.getItem("swarcraft-sonic-intro-v2-seen") === "1";
      if (!alreadySeen) window.sessionStorage.setItem("swarcraft-sonic-intro-v2-seen", "1");
    } catch {
      // Storage may be disabled; the in-memory ref still prevents repeat playback.
    }
    if (!alreadySeen) setShowSonicIntro(true);
  }, [booting, project]);

  // Debounced autosave: background worker jobs are authoritative while running.
  useEffect(() => {
    if (!project) return;
    if (suppressSaveRef.current) { suppressSaveRef.current = false; return; }
    if (jobRunningRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      setSaving(true);
      void api.saveProject(project)
        .catch(error => notify(error instanceof Error ? error.message : "Autosave failed"))
        .finally(() => setSaving(false));
    }, 650);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [project, notify]);

  const activeBoard = project?.soundboards?.find(board => board.id === activeDeck) ?? null;
  const boardTracks = useMemo(() => (project?.tracks ?? []).filter(track => track.deckId === activeDeck && track.slotCategory), [project, activeDeck]);
  const selectedTrack = project?.tracks.find(track => track.id === selectedTrackId) ?? boardTracks[0] ?? null;
  const selectedClip = selectedTrack?.clips.find(clip => clip.id === selectedClipId) ?? null;
  const deckGraphKeys = useMemo<Record<DeckId, string>>(() => ({
    A: JSON.stringify({ tracks: project?.tracks.filter(track => track.deckId === "A").map(track => ({ ...track, mute: false })),
      board: project?.soundboards?.find(board => board.id === "A"), crossfader: project?.crossfader }),
    B: JSON.stringify({ tracks: project?.tracks.filter(track => track.deckId === "B").map(track => ({ ...track, mute: false })),
      board: project?.soundboards?.find(board => board.id === "B"), crossfader: project?.crossfader }),
  }), [project]);
  useEffect(() => {
    if (!selectedClip) { setRangeStart(0); setRangeEnd(0); return; }
    setRangeStart(0);
    setRangeEnd(selectedClip.duration);
  }, [selectedClip?.id]);
  const audioDuration = Math.max(30, ...boardTracks.flatMap(track => track.clips.map(clip => clip.start + clip.duration)));
  const pixelWidth = Math.max(1100, audioDuration * zoom + 120);
  const melodyInstruments = instruments.filter(item => item.type === "melodic");
  const percussionInstruments = instruments.filter(item => item.type === "percussion");
  const targetVocalTrack = boardTracks.find(track => track.slotCategory === "vocals" && track.slotIndex === targetVocalIndex);
  const targetInstrumentTrack = boardTracks.find(track => track.slotCategory === "melodic" && track.slotIndex === targetInstrumentIndex);
  const targetPercussionTrack = boardTracks.find(
    track => track.slotCategory === "percussion" && track.slotIndex === targetPercussionIndex
  );
  const currentTaal = activeBoard?.taalId
    ? taals.find(taal => taal.id === activeBoard.taalId) ?? null
    : null;

  useEffect(() => {
    if (selectedTrack?.slotCategory === "vocals" && selectedTrack.slotIndex === targetVocalIndex) {
      setTargetVocalIndex(selectedTrack.slotIndex === 7 ? 1 : Math.max(1, selectedTrack.slotIndex + 1));
    }
    if (selectedTrack?.slotCategory === "melodic" && selectedTrack.slotIndex === targetInstrumentIndex) {
      setTargetInstrumentIndex(selectedTrack.slotIndex === 3 ? 1 : Math.max(1, selectedTrack.slotIndex + 1));
    }
    if (selectedTrack?.slotCategory === "percussion" && selectedTrack.slotIndex === targetPercussionIndex) {
      setTargetPercussionIndex(selectedTrack.slotIndex === 2 ? 1 : 2);
    }
  }, [selectedTrack?.id, selectedTrack?.slotCategory, selectedTrack?.slotIndex,
      targetVocalIndex, targetInstrumentIndex, targetPercussionIndex]);

  useEffect(() => {
    if (selectedTrack?.slotCategory !== "percussion") return;
    const matras = TAAL_CYCLES[activeBoard?.taalId ?? "keherva"] ?? 8;
    const bpm = Math.max(40, Number(activeBoard?.bpm ?? 120));
    const fourCycles = matras * 60 / bpm * 4;
    const start = selectedClip
      ? selectedClip.start
      : Math.max(0, deckPlayheadsRef.current[activeDeck] ?? 0);
    setPercussionRangeStart(Number(start.toFixed(2)));
    setPercussionRangeEnd(Number(Math.min(900, start + fourCycles).toFixed(2)));
  }, [selectedTrack?.id, selectedTrack?.slotCategory, selectedClip?.id, activeDeck]);

  useEffect(() => () => {
    taalPreviewAudioRef.current?.pause();
    taalPreviewAudioRef.current = null;
    if (taalPreviewUrlRef.current) URL.revokeObjectURL(taalPreviewUrlRef.current);
    taalPreviewUrlRef.current = null;
  }, []);

  const stemAttachmentKey = [
    boardTracks.find(track => track.slotCategory === "vocals" && track.slotIndex === 0)?.clips.map(clip => clip.assetId).join(",") ?? "",
    boardTracks.find(track => track.slotCategory === "percussion" && track.slotIndex === 0)?.clips.map(clip => clip.assetId).join(",") ?? "",
    boardTracks.find(track => track.slotCategory === "bass" && track.slotIndex === 0)?.clips.map(clip => clip.assetId).join(",") ?? "",
    boardTracks.find(track => track.slotCategory === "melodic" && track.slotIndex === 0)?.clips.map(clip => clip.assetId).join(",") ?? "",
  ].join("|");

  useEffect(() => {
    const hasAllFour = Boolean(activeBoard?.sourceAssetId && stemAttachmentKey.split("|").every(value => value.length > 0));
    if (!project || !hasAllFour) { setStemAudit(null); return; }
    let live = true;
    setStemAudit({ status: "checking", note: "Checking the attached vocal, percussion, bass and instrument stems." });
    void api.stemAudit(project.id, activeDeck).then(result => {
      if (live) setStemAudit({ status: result.status, note: result.note, error: result.error });
    }).catch(error => {
      if (live) setStemAudit({ status: "failed", error: error instanceof Error ? error.message : "Stem audit could not be completed" });
    });
    return () => { live = false; };
  }, [project?.id, activeDeck, activeBoard?.sourceAssetId, stemAttachmentKey]);

  useEffect(() => {
    if (!project || (!deckPlaying.A && !deckPlaying.B)) return;
    const timer = window.setInterval(() => {
      const next: Record<DeckId, number> = { ...deckPlayheadsRef.current };
      const ended: DeckId[] = [];
      for (const deck of ["A", "B"] as DeckId[]) {
        if (!deckPlaying[deck]) continue;
        const now = engine.getDeckSeconds(deck);
        const max = Math.max(0, ...project.tracks.filter(track => track.deckId === deck)
          .flatMap(track => track.clips.map(clip => clip.start + clip.duration)));
        if (max > 0 && now >= max) {
          engine.stopDeck(deck, false);
          next[deck] = 0;
          ended.push(deck);
        } else next[deck] = now;
      }
      deckPlayheadsRef.current = next;
      setDeckPlayheads(next);
      if (ended.includes("A")) setDeckPlaying(current => ({ ...current, A: false }));
      if (ended.includes("B")) setDeckPlaying(current => ({ ...current, B: false }));
    }, 70);
    return () => window.clearInterval(timer);
  }, [project, deckPlaying.A, deckPlaying.B, engine]);

  // Rebuild only the deck whose graph changed; do not restart the other board.
  useEffect(() => {
    if (!project) return;
    for (const deck of ["A", "B"] as DeckId[]) {
      const previous = previousDeckGraphKeysRef.current[deck];
      const next = deckGraphKeys[deck];
      previousDeckGraphKeysRef.current[deck] = next;
      if (previous === null || previous === next || !deckPlaying[deck]) continue;
      void engine.playDeck(project, deck, deckPlayheadsRef.current[deck]).catch(error => {
        engine.stopDeck(deck, true);
        setDeckPlaying(current => ({ ...current, [deck]: false }));
        notify(error instanceof Error ? error.message : `Soundboard ${deck} playback could not be rebuilt`);
      });
    }
  }, [deckGraphKeys, project, engine]);

  function chooseTrack(track: Track): void {
    setSelectedTrackId(track.id);
    setSelectedClipId(null);
  }
  function changeTrack(trackId: string, change: Partial<Track>): void {
    updateProject(draft => {
      const track = draft.tracks.find(item => item.id === trackId);
      if (track) Object.assign(track, change);
    });
  }
  function toggleSlotMute(track: Track): void {
    const deck = track.deckId ?? activeDeck;
    const muted = !track.mute;
    const snapshot = projectRef.current;
    const nextProject = snapshot ? structuredClone(snapshot) : null;
    const nextTrack = nextProject?.tracks.find(item => item.id === track.id);
    if (nextTrack) nextTrack.mute = muted;
    const changedLive = engine.setTrackMuted(deck, track.id, muted);
    changeTrack(track.id, { mute: muted });
    // A track that was muted at Play time is not in the active graph. Rebuild
    // only that deck when unmuting it; muting an audible slot is instantaneous.
    if (!changedLive && deckPlaying[deck] && nextProject) {
      void engine.playDeck(nextProject, deck, deckPlayheadsRef.current[deck]).catch(error => {
        engine.stopDeck(deck, true);
        setDeckPlaying(current => ({ ...current, [deck]: false }));
        notify(error instanceof Error ? error.message : `Soundboard ${deck} could not update this slot`);
      });
    }
  }
  function changeClip(trackId: string, clipId: string, change: Partial<Clip>): void {
    updateProject(draft => {
      const clip = draft.tracks.find(item => item.id === trackId)?.clips.find(item => item.id === clipId);
      if (clip) Object.assign(clip, change);
    });
  }
  function changeBoard(change: Partial<Soundboard>): void {
    updateProject(draft => {
      const board = draft.soundboards?.find(item => item.id === activeDeck);
      if (board) Object.assign(board, change);
    });
  }

  async function runJob(jobId: string, refreshAfter = true): Promise<JobStatus> {
    jobRunningRef.current = true;
    setBusy(true);
    const initial: JobStatus = { job_id: jobId, stage: "queued", progress: 0, status: "queued" };
    setJob(initial);
    try {
      const result = await waitForJob(jobId, setJob);
      if (result.status !== "completed") throw new Error(result.error ?? `Processing failed during ${result.stage}`);
      if (refreshAfter && projectRef.current) await refreshProject(projectRef.current.id);
      setJob(result);
      return result;
    } finally {
      jobRunningRef.current = false;
      setBusy(false);
    }
  }

  async function openProject(projectId: string): Promise<void> {
    if (!project || projectId === project.id) return;
    if (busy || importing) { notify("Finish or cancel the current audio operation before switching sessions."); return; }
    try {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      setSaving(true);
      await api.saveProject(project);
      engine.stop();
      setDeckPlaying({ A: false, B: false });
      setDeckPlayheads({ A: 0, B: 0 });
      deckPlayheadsRef.current = { A: 0, B: 0 };
      const next = normaliseProject(await api.getProject(projectId));
      suppressSaveRef.current = true;
      setProject(next);
      setActiveDeck("A");
      setSelectedTrackId(next.tracks.find(track => track.deckId === "A" && track.slotCategory === "vocals")?.id ?? null);
      setSelectedClipId(null);
      setProjects(current => [next, ...current.filter(item => item.id !== next.id)]);
      setJob(null);
      setStemAudit(null);
      notify(`Opened session: ${next.name}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not open this session");
    } finally { setSaving(false); }
  }

  async function createSession(): Promise<void> {
    if (!project) return;
    if (busy || importing) { notify("Finish or cancel the current audio operation before creating a session."); return; }
    try {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      await api.saveProject(project);
      const created = await api.createProject("New Cover Session");
      const fresh = createEmptyProject(created.id, created.name);
      await api.saveProject(fresh);
      engine.stop();
      setDeckPlaying({ A: false, B: false });
      setDeckPlayheads({ A: 0, B: 0 });
      deckPlayheadsRef.current = { A: 0, B: 0 };
      suppressSaveRef.current = true;
      setProject(fresh);
      setProjects(current => [fresh, ...current.filter(item => item.id !== fresh.id)]);
      setActiveDeck("A");
      setSelectedTrackId(fresh.tracks.find(track => track.deckId === "A" && track.slotCategory === "vocals")?.id ?? null);
      setSelectedClipId(null);
      setJob(null);
      setStemAudit(null);
      notify("New cover session created. Import a song to Soundboard A or B.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not create a new session");
    }
  }

  async function cancelCurrentJob(): Promise<void> {
    if (!job?.job_id || !busy) return;
    try {
      const result = await api.cancelJob(job.job_id);
      setJob(result);
      if (result.status === "completed") {
        notify("The audio job finished before cancellation arrived.");
      } else if (result.error) {
        notify(result.error);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not cancel the audio job");
    }
  }

  async function importSong(file: File): Promise<void> {
    if (!project) return;
    if (busy) {
      notify("Another audio job is still running. Cancel it or let it finish, then import your next song.");
      return;
    }
    if (busyDeck === activeDeck) {
      notify(`Finish the current Soundboard ${activeDeck} audio render before replacing its source. You can switch to the other board and import there.`);
      return;
    }
    if (activeBoard?.sourceAssetId && !window.confirm(`Replace the song on Soundboard ${activeDeck}? Its current 16-slot arrangement will be cleared.`)) return;
    setImporting(true);
    try {
      if (deckPlaying[activeDeck]) {
        engine.stopDeck(activeDeck, true);
        setDeckPlaying(current => ({ ...current, [activeDeck]: false }));
        setDeckPlayheads(current => ({ ...current, [activeDeck]: 0 }));
      }
      const asset = await api.upload(project.id, file, file.name, "source");
      const reference = makeReferenceTrack(activeDeck, [newClip(asset, 0)]);
      let bpm = activeBoard?.bpm ?? project.bpm;
      let beatOffset = activeBoard?.beatOffset ?? 0;
      let detectedTaalId: string | null = null;
      let detectedTaalConfidence: number | null = null;
      try {
        const analysis = await api.analyze(asset.asset_id);
        if (analysis.bpm >= 40 && analysis.bpm <= 240) bpm = analysis.bpm;
        if (analysis.beats.length) beatOffset = Math.max(0, analysis.beats[0]);
        detectedTaalId = analysis.taal?.id ?? null;
        detectedTaalConfidence = analysis.taal?.confidence ?? null;
      } catch { /* Rhythm recognition is retried automatically when tabla is generated. */ }
      updateProject(draft => {
        for (const track of draft.tracks) if (track.deckId === activeDeck && track.slotCategory) {
          track.clips = [];
          track.mute = false;
          track.solo = false;
        }
        draft.tracks = draft.tracks.filter(track => !(track.isReference && track.deckId === activeDeck));
        draft.tracks.push(reference);
        const board = draft.soundboards?.find(item => item.id === activeDeck);
        if (board) {
          board.sourceAssetId = asset.asset_id;
          board.sourceFilename = file.name;
          board.bpm = bpm;
          board.beatOffset = beatOffset;
          board.taalId = detectedTaalId;
          board.taalConfidence = detectedTaalConfidence;
          board.taalSource = detectedTaalId ? "auto" : "pending";
        }
      });
      setSelectedTrackId(boardTracks.find(track => track.slotCategory === "vocals" && track.slotIndex === 0)?.id ?? null);
      setSelectedClipId(null);
      setDeckPlayheads(current => ({ ...current, [activeDeck]: 0 }));
      notify(`${file.name} imported to Soundboard ${activeDeck}. Separate it to fill the original slots.`);
    } catch (error) { notify(error instanceof Error ? error.message : "Song import failed"); }
    finally { setImporting(false); }
  }

  async function addAudioToSelectedSlot(file: File): Promise<void> {
    if (!project || !selectedTrack) return;
    try {
      setBusyDeck(activeDeck);
      setBusy(true);
      const asset = await api.upload(project.id, file, file.name, "recording");
      const clip = newClip(asset, playhead);
      updateProject(draft => draft.tracks.find(track => track.id === selectedTrack.id)?.clips.push(clip));
      setSelectedClipId(clip.id);
      notify(`${file.name} added to ${slotLabel(selectedTrack)}`);
    } catch (error) { notify(error instanceof Error ? error.message : "Audio could not be added"); }
    finally { setBusy(false); setBusyDeck(null); }
  }

  async function replaceSelectedAudio(file: File): Promise<void> {
    if (!project || !selectedTrack || !selectedClip) return;
    try {
      setBusyDeck(activeDeck);
      setBusy(true);
      const asset = await api.upload(project.id, file, file.name, "recording");
      changeClip(selectedTrack.id, selectedClip.id, { assetId: asset.asset_id, offset: 0,
        duration: Math.max(.01, Math.min(asset.duration, selectedClip.duration)), fadeIn: 0, fadeOut: 0 });
      notify("Selected phrase replaced");
    } catch (error) { notify(error instanceof Error ? error.message : "Replacement failed"); }
    finally { setBusy(false); setBusyDeck(null); }
  }

  async function separateActiveBoard(): Promise<void> {
    if (!project || !activeBoard?.sourceAssetId || busy) { notify("Import a song into this soundboard first"); return; }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (deckPlaying[activeDeck]) {
      const position = engine.stopDeck(activeDeck, true);
      setDeckPlayheads(current => ({ ...current, [activeDeck]: position }));
      setDeckPlaying(current => ({ ...current, [activeDeck]: false }));
    }
    jobRunningRef.current = true;
    setBusyDeck(activeDeck);
    setBusy(true);
    try {
      await api.saveProject(project);
      const queued = await api.separate(project.id, activeBoard.sourceAssetId, quality, activeDeck);
      setJob({ job_id: queued.job_id, stage: "queued", progress: 0, status: "queued" });
      const result = await waitForJob(queued.job_id, setJob);
      if (result.status !== "completed") throw new Error(result.error ?? "Stem separation failed");
      const refreshed = await refreshProject(project.id);
      const audit = await api.stemAudit(project.id, activeDeck);
      setStemAudit({ status: audit.status, note: audit.note, error: audit.error });
      setJob(result);
      setSelectedTrackId(refreshed.tracks.find(track => track.deckId === activeDeck && track.slotCategory === "vocals" && track.slotIndex === 0)?.id ?? null);
      setSelectedClipId(null);
      if (audit.status === "passed") notify(`Soundboard ${activeDeck}: four stems passed the signal audit and are attached to the original slots.`);
      else notify(`Separation finished, but the stem audit needs attention: ${audit.error ?? audit.note ?? "Check the stem files."}`);
    } catch (error) { notify(error instanceof Error ? error.message : "Separation failed"); }
    finally { jobRunningRef.current = false; setBusy(false); setBusyDeck(null); }
  }

  async function toggleDeckPlayback(deck: DeckId): Promise<void> {
    if (!project) return;
    if (deckPlaying[deck]) {
      const position = engine.stopDeck(deck, true);
      setDeckPlayheads(current => ({ ...current, [deck]: position }));
      setDeckPlaying(current => ({ ...current, [deck]: false }));
      return;
    }
    try {
      await engine.playDeck(project, deck, deckPlayheadsRef.current[deck]);
      setDeckPlaying(current => ({ ...current, [deck]: true }));
    } catch (error) {
      notify(error instanceof Error ? error.message : `Soundboard ${deck} playback failed`);
    }
  }

  function stopDeckPlayback(deck: DeckId, rewind = true): void {
    const position = engine.stopDeck(deck, !rewind);
    setDeckPlayheads(current => ({ ...current, [deck]: rewind ? 0 : position }));
    setDeckPlaying(current => ({ ...current, [deck]: false }));
  }

  async function seekDeck(deck: DeckId, deltaSeconds: number): Promise<void> {
    if (!project) return;
    const wasPlaying = deckPlaying[deck] || engine.isDeckPlaying(deck);
    const current = wasPlaying
      ? engine.getDeckSeconds(deck)
      : deckPlayheadsRef.current[deck];
    const duration = Math.max(0, ...project.tracks
      .filter(track => (track.deckId ?? "A") === deck)
      .flatMap(track => track.clips.map(clip => clip.start + clip.duration)));
    const target = Math.max(0, Math.min(Math.max(0, duration - 0.02), current + deltaSeconds));

    // Stop and rebuild only the requested deck. The other soundboard keeps playing.
    engine.stopDeck(deck, false);
    const nextPositions = { ...deckPlayheadsRef.current, [deck]: target };
    deckPlayheadsRef.current = nextPositions;
    setDeckPlayheads(nextPositions);
    setDeckPlaying(currentPlaying => ({ ...currentPlaying, [deck]: false }));

    if (wasPlaying) {
      try {
        await engine.playDeck(project, deck, target);
        setDeckPlaying(currentPlaying => ({ ...currentPlaying, [deck]: true }));
      } catch (error) {
        engine.stopDeck(deck, true);
        setDeckPlaying(currentPlaying => ({ ...currentPlaying, [deck]: false }));
        notify(error instanceof Error ? error.message : `Soundboard ${deck} could not seek and resume`);
      }
    }
  }

  async function auditionTrack(track: Track): Promise<void> {
    if (!project) return;
    const isolated = structuredClone(project);
    isolated.tracks = isolated.tracks.map(item => item.deckId === (track.deckId ?? "A")
      ? ({ ...item, mute: item.id !== track.id, solo: false }) : item);
    try {
      const deck = track.deckId ?? "A";
      await engine.playDeck(isolated, deck, deckPlayheadsRef.current[deck]);
      setDeckPlaying(current => ({ ...current, [deck]: true }));
      setActiveDeck(deck);
      setSelectedTrackId(track.id);
      setSelectedClipId(null);
      notify(`Auditioning ${slotLabel(track)} alone`);
    } catch (error) { notify(error instanceof Error ? error.message : "Track audition failed"); }
  }

  async function auditionOriginal(): Promise<void> {
    if (!project) return;
    const ref = project.tracks.find(track => track.isReference && track.deckId === activeDeck);
    if (!ref) { notify("No original reference is loaded on this soundboard"); return; }
    const isolated = structuredClone(project);
    isolated.tracks = isolated.tracks.map(track => track.deckId === activeDeck
      ? ({ ...track, mute: track.id !== ref.id, solo: false }) : track);
    const source = isolated.tracks.find(track => track.id === ref.id);
    if (source) source.mute = false;
    try {
      await engine.playDeck(isolated, activeDeck, deckPlayheadsRef.current[activeDeck], true);
      setDeckPlaying(current => ({ ...current, [activeDeck]: true }));
      notify("Auditioning original reference");
    } catch (error) { notify(error instanceof Error ? error.message : "Reference audition failed"); }
  }

  function splitSelectedClip(): void {
    if (!selectedTrack || !selectedClip) { notify("Select a clip first"); return; }
    const relative = playhead - selectedClip.start;
    if (relative <= .01 || relative >= selectedClip.duration - .01) { notify("Move the playhead inside the selected clip first"); return; }
    const left: Clip = { ...selectedClip, id: uid(), duration: relative, fadeOut: Math.min(selectedClip.fadeOut, relative) };
    const right: Clip = { ...selectedClip, id: uid(), start: playhead, offset: selectedClip.offset + relative,
      duration: selectedClip.duration - relative, fadeIn: 0, fadeOut: Math.min(selectedClip.fadeOut, selectedClip.duration - relative) };
    updateProject(draft => {
      const track = draft.tracks.find(item => item.id === selectedTrack.id);
      if (track) track.clips = track.clips.flatMap(clip => clip.id === selectedClip.id ? [left, right] : [clip]);
    });
    setSelectedClipId(right.id);
    notify("Phrase split at the playhead");
  }

  function copySelectedClip(cut = false): void {
    if (!selectedTrack || !selectedClip || !selectedTrack.slotCategory) { notify("Select a clip first"); return; }
    setClipboard({ category: selectedTrack.slotCategory, clip: structuredClone(selectedClip) });
    if (cut) {
      updateProject(draft => {
        const target = draft.tracks.find(track => track.id === selectedTrack.id);
        if (target) target.clips = target.clips.filter(clip => clip.id !== selectedClip.id);
      });
      setSelectedClipId(null);
    }
    notify(cut ? "Phrase cut to the category clipboard" : "Phrase copied to the category clipboard");
  }

  function pasteClip(): void {
    if (!clipboard || !selectedTrack?.slotCategory || clipboard.category !== selectedTrack.slotCategory) {
      notify("Paste is allowed only into the same slot category"); return;
    }
    const clip = { ...structuredClone(clipboard.clip), id: uid(), start: playhead };
    updateProject(draft => draft.tracks.find(track => track.id === selectedTrack.id)?.clips.push(clip));
    setSelectedClipId(clip.id);
    notify(`Phrase pasted into ${slotLabel(selectedTrack)}`);
  }

  function deleteSelectedClip(): void {
    if (!selectedTrack || !selectedClip) return;
    updateProject(draft => {
      const track = draft.tracks.find(item => item.id === selectedTrack.id);
      if (track) track.clips = track.clips.filter(clip => clip.id !== selectedClip.id);
    });
    setSelectedClipId(null);
    notify("Selected clip removed");
  }

  function clearSelectedSlot(): void {
    if (!selectedTrack) return;
    if (!selectedTrack.clips.length) { notify("This slot is already empty"); return; }
    if (!window.confirm(`Remove all ${selectedTrack.clips.length} sound(s) from ${slotLabel(selectedTrack)}? This does not delete the uploaded source file.`)) return;
    updateProject(draft => {
      const target = draft.tracks.find(track => track.id === selectedTrack.id);
      if (target) target.clips = [];
    });
    setSelectedClipId(null);
    notify(`${slotLabel(selectedTrack)} cleared`);
  }

  function setRangeInAtPlayhead(): void {
    if (!selectedClip) return;
    const relative = Math.max(0, Math.min(selectedClip.duration, playhead - selectedClip.start));
    setRangeStart(Math.min(relative, Math.max(0, rangeEnd - 0.12)));
  }

  function setRangeOutAtPlayhead(): void {
    if (!selectedClip) return;
    const relative = Math.max(0, Math.min(selectedClip.duration, playhead - selectedClip.start));
    setRangeEnd(Math.max(relative, rangeStart + 0.12));
  }

  function beginClipDrag(event: PointerEvent<HTMLButtonElement>, track: Track, clip: Clip): void {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelectedTrackId(track.id);
    setSelectedClipId(clip.id);
    dragRef.current = { trackId: track.id, clipId: clip.id, startX: event.clientX, startTime: clip.start, moved: false };
  }
  function moveClipDrag(event: PointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(delta) < 5) return;
    drag.moved = true;
    const start = Math.max(0, Math.min(900 - (projectRef.current?.tracks.find(track => track.id === drag.trackId)?.clips.find(clip => clip.id === drag.clipId)?.duration ?? 0.01), drag.startTime + delta / zoom));
    updateProject(draft => {
      const clip = draft.tracks.find(track => track.id === drag.trackId)?.clips.find(item => item.id === drag.clipId);
      if (clip) clip.start = start;
    });
  }
  function endClipDrag(): void { dragRef.current = null; }

  async function renderSelectedClipSource(startRelative = 0, endRelative?: number): Promise<Asset> {
    if (!project || !selectedTrack || !selectedClip) throw new Error("Select a phrase first");
    const start = Math.max(0, Math.min(selectedClip.duration, startRelative));
    const end = Math.max(start, Math.min(selectedClip.duration, endRelative ?? selectedClip.duration));
    const duration = end - start;
    if (duration < 0.12) throw new Error("Choose a phrase range longer than 0.12 seconds");
    const isolated = structuredClone(project);
    isolated.tracks = isolated.tracks.filter(track => track.id === selectedTrack.id).map(track => ({
      ...track, mute: false, solo: false,
      clips: [{ ...selectedClip, muted: false, start: 0, offset: selectedClip.offset + start, duration,
        fadeIn: start <= 0.001 ? selectedClip.fadeIn : 0,
        fadeOut: end >= selectedClip.duration - 0.001 ? selectedClip.fadeOut : 0 }],
    }));
    isolated.crossfader = selectedTrack.deckId === "A" ? -1 : 1;
    const blob = await engine.renderOffline(isolated, 0, duration);
    const filename = `cover-phrase-${selectedClip.id}-${start.toFixed(2)}-${end.toFixed(2)}.wav`;
    return api.upload(project.id, new File([blob], filename, { type: "audio/wav" }), filename, "export");
  }

  async function createVocalOctave(semitones: -12 | 0 | 12): Promise<void> {
    if (!project || !selectedTrack || selectedTrack.slotCategory !== "vocals" || !selectedClip) { notify("Select a vocal phrase first"); return; }
    const target = targetVocalTrack;
    if (!target) { notify("Choose a destination vocal slot"); return; }
    const start = Math.max(0, Math.min(selectedClip.duration, rangeStart));
    const end = Math.max(start, Math.min(selectedClip.duration, rangeEnd || selectedClip.duration));
    const duration = end - start;
    if (duration < 0.12) { notify("Choose a phrase range longer than 0.12 seconds"); return; }
    setBusyDeck(activeDeck);
    try {
      setBusy(true);
      let outputAssetId: string;
      let outputOffset = 0;
      if (semitones === 0) {
        outputAssetId = selectedClip.assetId;
        outputOffset = selectedClip.offset + start;
      } else {
        const source = await renderSelectedClipSource(start, end);
        const response = await api.vocalOctave(project.id, source.asset_id, semitones);
        const result = await runJob(response.job_id, false);
        outputAssetId = String(result.result?.audio_asset_id ?? "");
        if (!outputAssetId) throw new Error("The octave processor returned no rendered audio asset");
      }
      const outputClip: Clip = semitones === 0
        ? { ...structuredClone(selectedClip), id: uid(), assetId: outputAssetId,
            start: selectedClip.start + start, offset: outputOffset, duration,
            fadeIn: start <= 0.001 ? selectedClip.fadeIn : 0,
            fadeOut: end >= selectedClip.duration - 0.001 ? selectedClip.fadeOut : 0, muted: false }
        : { ...structuredClone(selectedClip), id: uid(), assetId: outputAssetId,
            start: selectedClip.start + start, offset: 0, duration, pitchShift: 0, gainDb: 0,
            fadeIn: 0, fadeOut: 0, muted: false };
      updateProject(draft => draft.tracks.find(track => track.id === target.id)?.clips.push(outputClip));
      setSelectedTrackId(target.id);
      setSelectedClipId(outputClip.id);
      notify(semitones === 0 ? "Phrase double created for the selected range" : `${semitones > 0 ? "Upper" : "Lower"} octave phrase rendered for ${formatTime(duration)}`);
    } catch (error) { notify(error instanceof Error ? error.message : "Vocal octave render failed"); }
    finally { jobRunningRef.current = false; setBusy(false); setBusyDeck(null); }
  }

  async function convertSelectedPhrase(): Promise<void> {
    if (!project || !selectedTrack || !selectedClip || selectedTrack.slotCategory !== "melodic") {
      notify("Select a melodic source clip first");
      return;
    }
    const destination = targetInstrumentTrack;
    const instrument = instruments.find(item => item.id === targetInstrumentId);
    if (!destination || destination.slotCategory !== "melodic" || destination.deckId !== activeDeck) {
      notify("Choose a valid destination instrument slot on this soundboard");
      return;
    }
    if (destination.id === selectedTrack.id) {
      notify("Choose a different destination slot so the source phrase remains untouched");
      return;
    }
    if (!instrument) {
      notify("The selected instrument is not available in the instrument catalogue");
      return;
    }

    const start = Math.max(0, Math.min(selectedClip.duration, rangeStart));
    const end = Math.max(start, Math.min(selectedClip.duration, rangeEnd));
    const duration = end - start;
    if (duration < 0.12) {
      notify("Choose an IN/OUT range of at least 0.12 seconds");
      return;
    }

    jobRunningRef.current = true;
    setBusyDeck(activeDeck);
    setBusy(true);
    try {
      // Export only the selected clip region. The source lane is not changed.
      const source = await renderSelectedClipSource(start, end);
      const expectedTimelineStart = selectedClip.start + start;
      if (Math.abs(source.duration - duration) > 0.18) {
        throw new Error(`Phrase export was ${source.duration.toFixed(2)}s; expected ${duration.toFixed(2)}s. No instrument clip was inserted.`);
      }

      await api.saveProject(project);
      const response = await api.melody(
        project.id, source.asset_id, instrument.id, 60, destination.id, expectedTimelineStart
      );
      const result = await runJob(response.job_id, true);
      if (String(result.result?.target_track_id ?? "") !== destination.id) {
        throw new Error("The renderer did not confirm the selected destination instrument slot. The original phrase was preserved.");
      }
      const updated = await api.getProject(project.id);
      const normalised = normaliseProject(updated);
      const destinationLane = normalised.tracks.find(track => track.id === destination.id);
      if (!destinationLane || destinationLane.slotCategory !== "melodic" || destinationLane.deckId !== activeDeck) {
        throw new Error("The renderer finished, but the requested destination instrument slot could not be found. The source phrase was left unchanged.");
      }

      const generatedId = String(result.result?.audio_asset_id ?? "");
      if (!generatedId) throw new Error("The instrument renderer did not return an audio asset.");
      destinationLane.instrumentId = instrument.id;
      destinationLane.name = `${instrument.name} ${Number(destinationLane.slotIndex ?? 0) + 1}`;
      let inserted = destinationLane.clips.find(clip => clip.assetId === generatedId);
      if (!inserted) {
        inserted = {
          id: uid(), assetId: generatedId, start: expectedTimelineStart, offset: 0,
          duration, gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null,
        };
        destinationLane.clips.push(inserted);
      }
      await api.saveProject(normalised);
      suppressSaveRef.current = true;
      setProject(normalised);
      setSelectedTrackId(destinationLane.id);
      setSelectedClipId(inserted.id);
      notify(`${instrument.name} phrase placed in ${slotLabel(destinationLane)} · ${formatTime(expectedTimelineStart)}–${formatTime(expectedTimelineStart + duration)}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Instrument conversion failed");
    } finally {
      jobRunningRef.current = false;
      setBusy(false);
      setBusyDeck(null);
    }
  }

  async function playTaalPreviewSample(taalId: string): Promise<void> {
    if (!taalId) return;
    try {
      taalPreviewAudioRef.current?.pause();
      taalPreviewAudioRef.current = null;
      if (taalPreviewUrlRef.current) URL.revokeObjectURL(taalPreviewUrlRef.current);
      taalPreviewUrlRef.current = null;

      const blob = await api.previewTaal(taalId, activeBoard?.bpm ?? 120);
      const url = URL.createObjectURL(blob);
      taalPreviewUrlRef.current = url;
      const audio = new Audio(url);
      taalPreviewAudioRef.current = audio;
      setPreviewingTaalId(taalId);
      audio.onended = () => {
        setPreviewingTaalId(current => current === taalId ? null : current);
        if (taalPreviewUrlRef.current === url) {
          URL.revokeObjectURL(url);
          taalPreviewUrlRef.current = null;
        }
      };
      audio.onerror = () => {
        setPreviewingTaalId(null);
        notify("The taal preview could not be decoded by this browser");
      };
      await audio.play();
    } catch (error) {
      setPreviewingTaalId(null);
      notify(error instanceof Error ? error.message : "Could not play the taal sample");
    }
  }

  async function generateSyncedPercussion(): Promise<void> {
    if (!project || !selectedTrack || selectedTrack.slotCategory !== "percussion") {
      notify("Select a percussion lane first");
      return;
    }
    const destination = targetPercussionTrack;
    if (!destination || destination.slotCategory !== "percussion" || destination.deckId !== activeDeck) {
      notify("Choose a destination percussion slot on this soundboard");
      return;
    }
    if (destination.id === selectedTrack.id) {
      notify("Choose a different destination slot so the source lane is preserved");
      return;
    }

    const requestedStart = Math.max(0, Number(percussionRangeStart));
    const requestedEnd = Math.min(900, Number(percussionRangeEnd));
    if (!Number.isFinite(requestedStart) || !Number.isFinite(requestedEnd) || requestedEnd - requestedStart < 0.5) {
      notify("Choose a timeline range of at least 0.5 seconds");
      return;
    }

    jobRunningRef.current = true;
    setBusyDeck(activeDeck);
    setBusy(true);
    try {
      const workingProject = structuredClone(project);
      const board = workingProject.soundboards?.find(item => item.id === activeDeck);
      if (!board) throw new Error(`Soundboard ${activeDeck} is unavailable`);

      // Analyse the imported song once. If the taal confidence is below 80%,
      // save the estimate and wait for the user to choose and preview a taal.
      if (board.taalSource !== "manual" && (board.taalSource !== "auto" || board.taalConfidence == null)) {
        if (!board.sourceAssetId) {
          throw new Error("Import a song first so SwarCraft can analyse its BPM and rhythm.");
        }
        notify(`Analysing Soundboard ${activeDeck}'s rhythm…`);
        const analysis = await api.analyze(board.sourceAssetId);
        const detected = analysis.taal;
        if (!detected?.id) throw new Error("Rhythm analysis did not return a usable taal estimate.");
        board.taalId = detected.id;
        board.taalConfidence = Math.max(0, Math.min(1, Number(detected.confidence ?? 0)));
        board.taalSource = "auto";
        if (analysis.bpm >= 40 && analysis.bpm <= 240) board.bpm = analysis.bpm;
        if (analysis.beats.length) board.beatOffset = Math.max(0, analysis.beats[0]);
        suppressSaveRef.current = true;
        setProject(workingProject);
        await api.saveProject(workingProject);
        if (board.taalConfidence < 0.80) {
          notify(`Taal confidence is ${Math.round(board.taalConfidence * 100)}%. Choose a taal below; selecting it will play its tabla sample.`);
          return;
        }
      }

      if (board.taalSource !== "manual" && (board.taalConfidence ?? 0) < 0.80) {
        notify(`Taal confidence is ${Math.round((board.taalConfidence ?? 0) * 100)}%. Choose a taal below and listen to its sample before generating.`);
        return;
      }
      if (!board.taalId) throw new Error("Choose a taal before generating percussion.");
      if (!board.sourceAssetId && board.taalSource !== "manual") {
        throw new Error("Import a song to detect BPM, or select a taal manually.");
      }

      const taal = taals.find(item => item.id === board.taalId);
      if (!taal) throw new Error("The selected taal is not in the loaded catalogue. Reload the studio and retry.");
      const cycleSeconds = (taal.matras * 60) / board.bpm;
      const beatOffset = Math.max(0, Number(board.beatOffset ?? 0));
      // Start at the next full taal cycle on the analysed beat grid.
      const cyclesFromOffset = Math.max(0, Math.ceil((requestedStart - beatOffset - 0.0001) / cycleSeconds));
      const start = beatOffset + cyclesFromOffset * cycleSeconds;
      const duration = requestedEnd - start;
      if (duration < 0.5) {
        throw new Error("The selected range ends before the next taal cycle. Extend the OUT point or move the IN point earlier.");
      }
      const bars = Math.max(1, Math.ceil(duration / cycleSeconds));

      await api.saveProject(workingProject);
      const response = await api.generateTaal({
        project_id: workingProject.id,
        taal_id: taal.id,
        instrument_id: targetPercussionId,
        bpm: board.bpm,
        bars,
        duration_seconds: duration,
        sections: [],
        tonic: workingProject.tonic,
        target_track_id: destination.id,
        start_seconds: start,
        variation: false,
      });
      const result = await runJob(response.job_id, true);
      if (String(result.result?.target_track_id ?? "") !== destination.id) {
        throw new Error("The tabla renderer did not confirm the selected destination percussion slot.");
      }
      const refreshed = normaliseProject(await api.getProject(workingProject.id));
      const lane = refreshed.tracks.find(track => track.id === destination.id);
      const percussionInstrument = percussionInstruments.find(item => item.id === targetPercussionId);
      if (!lane || lane.slotCategory !== "percussion" || lane.deckId !== activeDeck) {
        throw new Error("Tabla was rendered, but the requested destination percussion slot could not be found.");
      }
      if (percussionInstrument) {
        lane.instrumentId = percussionInstrument.id;
        lane.name = `${percussionInstrument.name} ${Number(lane.slotIndex ?? 0) + 1}`;
      }
      const generatedId = String(result.result?.audio_asset_id ?? "");
      if (!generatedId) throw new Error("Tabla generation finished without returning an audio asset.");
      let inserted = lane.clips.find(clip => clip.assetId === generatedId);
      if (!inserted) {
        inserted = {
          id: uid(), assetId: generatedId, start, offset: 0, duration,
          gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null,
        };
        lane.clips.push(inserted);
      }
      await api.saveProject(refreshed);
      suppressSaveRef.current = true;
      setProject(refreshed);
      setSelectedTrackId(lane.id);
      setSelectedClipId(inserted.id);
      const score = board.taalSource === "manual"
        ? "manual taal selection"
        : `${Math.round((board.taalConfidence ?? 0) * 100)}% match`;
      notify(`Tabla generated in ${slotLabel(lane)} · ${taal.name} · ${score} · ${formatTime(start)}–${formatTime(start + duration)}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Tabla generation failed");
    } finally {
      jobRunningRef.current = false;
      setBusy(false);
      setBusyDeck(null);
    }
  }

  async function exportMix(): Promise<void> {
    if (!project) return;
    try {
      setBusy(true);
      const duration = Math.max(1, ...project.tracks.filter(track => !track.isReference).flatMap(track => track.clips.map(clip => clip.start + clip.duration)));
      const blob = await engine.renderOffline(project, 0, duration);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = `${project.name.replace(/[^a-z0-9-_]+/gi, "-")}-cover-mix.wav`;
      anchor.click(); URL.revokeObjectURL(url);
      notify("Cover mix exported as WAV");
    } catch (error) { notify(error instanceof Error ? error.message : "Mix export failed"); }
    finally { setBusy(false); }
  }

  function pickFile(input: HTMLInputElement | null, file: File | null): void {
    if (!file) return;
    if (input === sourceInputRef.current) void importSong(file);
    else if (input === replaceInputRef.current) void replaceSelectedAudio(file);
    else void addAudioToSelectedSlot(file);
    if (input) input.value = "";
  }

  const progress = job?.progress ?? 0;
  const playheadPosition = playhead * zoom;
  const deckDuration = Math.max(30, ...boardTracks.flatMap(track => track.clips.map(clip => clip.start + clip.duration)));
  const allProjectTracks = project?.tracks ?? [];
  const visibleTicks = Array.from({ length: Math.ceil(deckDuration / 15) + 1 }, (_, index) => index * 15);
  const selectedCategory = selectedTrack?.slotCategory ?? null;

  if (booting) return <main className="sw-app-loading"><div className="sw-loading-orb"/><strong>Preparing SwarCraft Cover Studio</strong><span>Loading your soundboards and audio assets…</span></main>;
  if (!project) return <main className="sw-app-loading"><strong>Could not load the project</strong><span>Check that Docker services are running, then refresh.</span></main>;

  return (
    <main className="sw-shell">
      <header className="sw-topbar">
        <button type="button" className="sw-brand" onClick={replaySonicIntro} aria-label="Replay SwarCraft opening animation" title="Replay SwarCraft intro">
          <span className="sw-brand-mark"><SwarCraftMark className="sw-brand-mark-svg" /></span>
          <span className="sw-brand-copy"><strong>SWARCRAFT</strong><small>COVER STUDIO</small></span>
        </button>
        <div className="sw-session-name"><span className="sw-live-dot"/> <input aria-label="Project name" value={project.name} onChange={event => updateProject(draft => { draft.name = event.target.value; })}/><span className="sw-save-state">{saving ? "SAVING" : "SAVED"}</span></div>
        <div className="sw-top-actions"><select className="sw-project-switcher" aria-label="Open cover session" value={project.id} onChange={event => void openProject(event.target.value)} disabled={busy || importing}><option value={project.id}>{project.name}</option>{projects.filter(item => item.id !== project.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button className="sw-new-session-button" onClick={() => void createSession()} disabled={busy || importing}>＋ Session</button><button className="sw-quiet-button" onClick={() => setMixerOpen(value => !value)}>{mixerOpen ? "Hide mixer" : "Mixer"}</button><button className="sw-export-button" onClick={() => void exportMix()} disabled={busy}>↗ Export cover</button></div>
      </header>

      <section className="sw-deckbar">
        <div className="sw-deck-tabs" role="tablist" aria-label="Soundboards">
          {(["A", "B"] as DeckId[]).map(deck => <button key={deck} role="tab" aria-selected={activeDeck === deck} className={`sw-deck-tab ${activeDeck === deck ? `active deck-${deck.toLowerCase()}` : ""}`} onClick={() => { setActiveDeck(deck); setSelectedClipId(null); const first = project.tracks.find(track => track.deckId === deck && track.slotCategory === "vocals"); setSelectedTrackId(first?.id ?? null); }}><span>DECK {deck}</span><strong>{project.soundboards?.find(board => board.id === deck)?.sourceFilename ?? `Soundboard ${deck}`}</strong></button>)}
        </div>
        <div className="sw-deck-actions">
          <input ref={sourceInputRef} type="file" accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg" hidden onChange={event => pickFile(sourceInputRef.current, event.target.files?.[0] ?? null)}/>
          <button className="sw-secondary-button" onClick={() => sourceInputRef.current?.click()} disabled={importing || busy || busyDeck === activeDeck}>{importing ? "Importing…" : "＋ Import song"}</button>
          <select className="sw-quality-select" aria-label="Stem separation quality" value={quality} onChange={event => setQuality(event.target.value as "fast" | "best")} disabled={busy}><option value="fast">Fast split</option><option value="best">Best quality</option></select>
          {stemAudit?.status === "checking" && <span className="sw-audit-inline">Checking stems…</span>}
          {stemAudit?.status === "failed" && <span className="sw-audit-inline warning" title={stemAudit.error ?? stemAudit.note}>Stem check needs attention</span>}
          <button className="sw-primary-button" onClick={() => void separateActiveBoard()} disabled={busy || importing || !activeBoard?.sourceAssetId}>{busy ? "Processing…" : "✦ Separate into slots"}</button>
        </div>
      </section>

      <section className="sw-transport-panel">
        <div className="sw-board-transport" aria-label="Independent soundboard playback">
          {(["A", "B"] as DeckId[]).map(deck => (
            <div className={`sw-board-transport-card deck-${deck.toLowerCase()} ${deckPlaying[deck] ? "is-playing" : ""}`} key={deck}>
              <div className="sw-board-transport-label"><span>DECK {deck}</span><strong>{formatTime(deckPlayheads[deck])}</strong></div>
              <button className="sw-transport-play" aria-label={`${deckPlaying[deck] ? "Pause" : "Play"} Soundboard ${deck}`} aria-pressed={deckPlaying[deck]} onClick={() => void toggleDeckPlayback(deck)}>{deckPlaying[deck] ? "Ⅱ" : "▶"}</button>
              <button className="sw-transport-stop" aria-label={`Stop Soundboard ${deck}`} onClick={() => stopDeckPlayback(deck, true)}>■</button>
              <button aria-label={`Select Soundboard ${deck}`} className={activeDeck === deck ? "sw-board-select active" : "sw-board-select"} onClick={() => { setActiveDeck(deck); setSelectedClipId(null); const first = project.tracks.find(track => track.deckId === deck && track.slotCategory === "vocals"); setSelectedTrackId(first?.id ?? null); }}>{activeDeck === deck ? "EDITING" : "EDIT"}</button>
            </div>
          ))}
        </div>
        <div className="sw-mix-controls">
          <div className="sw-bpm-control"><label>BPM</label><input type="number" min={40} max={240} step={0.1} value={activeBoard?.bpm ?? 120} onChange={event => changeBoard({ bpm: Math.max(40, Math.min(240, Number(event.target.value) || 120)) })}/></div>
          <div className="sw-taal-control sw-taal-auto" aria-live="polite">
            <label>TAAL · {activeBoard?.taalSource === "manual" ? "MANUAL" : "AUTO"}</label>
            <div className="sw-taal-readout">
              <strong>{currentTaal?.name ?? "Detected on import"}</strong>
              <small>{activeBoard?.taalSource === "manual"
                ? "User-selected rhythm"
                : activeBoard?.taalSource === "auto"
                  ? `${Math.round((activeBoard.taalConfidence ?? 0) * 100)}% ${((activeBoard.taalConfidence ?? 0) < 0.80) ? "· choose manually" : "rhythm match"}`
                  : "Will analyse the imported song"}</small>
            </div>
          </div>
          <div className="sw-crossfader"><div><label>CROSSFADER</label><span>A ↔ B · SHARED MIX</span></div><input aria-label="Crossfader" type="range" min={-1} max={1} step={0.01} value={project.crossfader ?? 0} onChange={event => updateProject(draft => { draft.crossfader = Number(event.target.value); })}/><div className="sw-cross-labels"><span>A</span><span>CENTER</span><span>B</span></div></div>
        </div>
        <MasterSpectrum engine={engine} active={deckPlaying.A || deckPlaying.B}/>
      </section>

      <div className="sw-studio-grid">
        <section className="sw-arrangement-panel">
          <div className="sw-section-heading"><div><span className="sw-eyebrow">ARRANGEMENT</span><h1>{activeBoard?.name ?? `Soundboard ${activeDeck}`}</h1><p>16 fixed lanes · drag clips to arrange · select a phrase to edit</p></div><div className="sw-toolbar-actions"><button onClick={auditionOriginal} disabled={!activeBoard?.sourceAssetId}>◉ Hear original</button><button className="sw-seek-button" onClick={() => void seekDeck(activeDeck, -10)} title="Move 10 seconds backward">‹ 10s</button><button className="sw-seek-button" onClick={() => void seekDeck(activeDeck, 10)} title="Move 10 seconds forward">10s ›</button><button onClick={() => stopDeckPlayback(activeDeck, true)}>↺ Rewind</button><label className="sw-zoom">ZOOM <input type="range" min={1.6} max={10} step={0.2} value={zoom} onChange={event => setZoom(Number(event.target.value))}/></label></div></div>
          <div className="sw-timeline-scroll"><div className="sw-timeline-content" style={{ width: pixelWidth }}>
            <div className="sw-ruler"><div className="sw-ruler-label">TRACK / SLOT</div><div className="sw-ruler-measures">{visibleTicks.map(tick => <span key={tick} style={{ left: tick * zoom }}>{formatTime(tick)}</span>)}</div></div>
            {CATEGORY_ORDER.map(category => {
              const meta = CATEGORY_META[category];
              const categoryTracks = boardTracks.filter(track => track.slotCategory === category).sort((a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0));
              return <div className={`sw-category-group category-${category}`} key={category}>
                <div className="sw-category-heading"><span style={{ color: meta.color }}>{meta.icon}</span><strong>{meta.label}</strong><small>{SLOT_COUNTS[category]} SLOTS</small></div>
                {categoryTracks.map(track => <div className={`sw-lane ${selectedTrackId === track.id ? "selected" : ""}`} key={track.id}>
                  <div className="sw-lane-label" onClick={() => chooseTrack(track)} role="button" tabIndex={0} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") chooseTrack(track); }}>
                    <span className="sw-lane-color" style={{ background: meta.color, boxShadow: `0 0 12px ${meta.glow}` }}/><div className="sw-lane-title"><strong>{slotLabel(track)}</strong><small>{track.clips.length ? `${track.clips.length} CLIP${track.clips.length === 1 ? "" : "S"}` : "EMPTY SLOT"}</small></div>
                    <div className="sw-lane-buttons"><button className={track.mute ? "on" : ""} title={track.mute ? "Unmute slot" : "Mute slot"} aria-label={track.mute ? `Unmute ${slotLabel(track)}` : `Mute ${slotLabel(track)}`} aria-pressed={track.mute} onClick={event => { event.preventDefault(); event.stopPropagation(); toggleSlotMute(track); }}>{track.mute ? "×" : "M"}</button><button title="Audition this slot alone" onClick={event => { event.stopPropagation(); void auditionTrack(track); }}>▶</button></div>
                  </div>
                  <div className="sw-lane-track" style={{ width: pixelWidth - 220, backgroundSize: `${zoom * 4}px 100%` }} onClick={() => chooseTrack(track)}>
                    {track.clips.map(clip => <button type="button" key={clip.id} className={`sw-clip ${selectedClipId === clip.id && selectedTrackId === track.id ? "chosen" : ""}`} style={{ left: clip.start * zoom, width: Math.max(58, clip.duration * zoom), borderColor: meta.color, backgroundColor: `${meta.color}18`, "--clip-color": meta.color, "--clip-glow": meta.glow } as CSSProperties}
                      onPointerDown={event => beginClipDrag(event, track, clip)} onPointerMove={moveClipDrag} onPointerUp={endClipDrag} onPointerCancel={endClipDrag} onClick={event => { event.stopPropagation(); setSelectedTrackId(track.id); setSelectedClipId(clip.id); }}>
                      <span className="sw-clip-title">{track.name}</span><Waveform assetId={clip.assetId} color={meta.color}/><span className="sw-clip-time">{formatTime(clip.start)} · {formatTime(clip.duration)}</span>
                    </button>)}
                    <span className="sw-playhead" style={{ left: playheadPosition }}/>
                  </div>
                </div>)}
              </div>;
            })}
          </div></div>
          <div className="sw-timeline-footer"><span>{clipboard ? `CLIPBOARD · ${clipboard.category.toUpperCase()}` : "CATEGORY-LOCKED CLIPBOARD"}</span><div><button onClick={() => copySelectedClip(false)} disabled={!selectedClip}>Copy</button><button onClick={() => copySelectedClip(true)} disabled={!selectedClip}>Cut</button><button onClick={pasteClip} disabled={!clipboard || clipboard.category !== selectedCategory}>Paste at playhead</button><button onClick={splitSelectedClip} disabled={!selectedClip}>Split</button><button onClick={deleteSelectedClip} disabled={!selectedClip}>Delete</button></div></div>
        </section>

        <aside className="sw-inspector">
          <div className="sw-inspector-head"><div><span className="sw-eyebrow">CONTEXT INSPECTOR</span><h2>{selectedClip ? "Edit phrase" : selectedTrack ? slotLabel(selectedTrack) : "Slot controls"}</h2></div><span className="sw-inspector-dot"/></div>
          {selectedTrack ? <>
            <div className="sw-inspector-slot"><span className="sw-slot-icon" style={{ color: CATEGORY_META[selectedTrack.slotCategory ?? "melodic"].color }}>{CATEGORY_META[selectedTrack.slotCategory ?? "melodic"].icon}</span><div><strong>{slotLabel(selectedTrack)}</strong><small>{selectedTrack.slotCategory?.toUpperCase()} · DECK {selectedTrack.deckId}</small></div></div>
            <div className="sw-inspector-section"><label>SLOT VOLUME <b>{selectedTrack.gainDb.toFixed(1)} dB</b></label><input type="range" min={-36} max={6} step={0.5} value={selectedTrack.gainDb} onChange={event => changeTrack(selectedTrack.id, { gainDb: Number(event.target.value) })}/></div>
            <div className="sw-inspector-actions"><button onClick={() => laneInputRef.current?.click()}>＋ Add audio</button><button onClick={() => setShowSourceReference(value => !value)}>{showSourceReference ? "Hide source" : "Source info"}</button><button className="sw-danger-button" onClick={clearSelectedSlot} disabled={!selectedTrack.clips.length}>Clear slot</button></div>
            <button className={`sw-slot-mute-toggle ${selectedTrack.mute ? "muted" : ""}`} aria-pressed={selectedTrack.mute} onClick={() => toggleSlotMute(selectedTrack)}>{selectedTrack.mute ? "◉ Unmute this slot" : "◉ Mute this slot"}</button>
            {showSourceReference && <div className="sw-note-card">{activeBoard?.sourceFilename ?? "No source imported"}<small>The original reference is hidden from the mix by default. It is retained for comparison and stem separation.</small></div>}
            {selectedClip ? <>
              <div className="sw-inspector-section sw-clip-controls"><label>SELECTED PHRASE <b>{formatTime(selectedClip.duration)}</b></label><div className="sw-clip-mini-actions"><button onClick={() => replaceInputRef.current?.click()}>Replace audio</button><button onClick={splitSelectedClip}>Split here</button><button className="sw-danger-button" onClick={deleteSelectedClip}>Delete phrase</button></div></div>
              <div className="sw-range-card">
                <div className="sw-range-heading"><strong>PROCESS ONLY THIS RANGE</strong><span>{formatTime(Math.max(0, rangeEnd - rangeStart))}</span></div>
                <div className="sw-range-inputs">
                  <label>IN · SEC<input type="number" min={0} max={Math.max(0, selectedClip.duration - 0.12)} step={0.1} value={Number(rangeStart.toFixed(2))} onChange={event => setRangeStart(Math.max(0, Math.min(rangeEnd - 0.12, Number(event.target.value) || 0)))}/></label>
                  <label>OUT · SEC<input type="number" min={0.12} max={selectedClip.duration} step={0.1} value={Number(rangeEnd.toFixed(2))} onChange={event => setRangeEnd(Math.max(rangeStart + 0.12, Math.min(selectedClip.duration, Number(event.target.value) || selectedClip.duration)))}/></label>
                </div>
                <div className="sw-range-sliders">
                  <label>IN POINT<input aria-label="Phrase IN point" type="range" min={0} max={Math.max(0, selectedClip.duration - 0.12)} step={0.05} value={rangeStart} onChange={event => setRangeStart(Math.min(Number(event.target.value), rangeEnd - 0.12))}/></label>
                  <label>OUT POINT<input aria-label="Phrase OUT point" type="range" min={0.12} max={selectedClip.duration} step={0.05} value={rangeEnd} onChange={event => setRangeEnd(Math.max(Number(event.target.value), rangeStart + 0.12))}/></label>
                </div>
                <div className="sw-range-actions"><button onClick={setRangeInAtPlayhead}>Set IN at playhead</button><button onClick={setRangeOutAtPlayhead}>Set OUT at playhead</button><button onClick={() => { setRangeStart(0); setRangeEnd(selectedClip.duration); }}>Whole phrase</button></div>
                <small>Octave doubles and instrument re-voicing will be created only in this time range. The source clip remains unchanged.</small>
              </div>
              <div className="sw-inspector-section"><label>CLIP VOLUME <b>{selectedClip.gainDb.toFixed(1)} dB</b></label><input type="range" min={-36} max={6} step={0.5} value={selectedClip.gainDb} onChange={event => changeClip(selectedTrack.id, selectedClip.id, { gainDb: Number(event.target.value) })}/></div>
              <div className="sw-fade-grid"><div><label>FADE IN <b>{selectedClip.fadeIn.toFixed(1)}s</b></label><input type="range" min={0} max={Math.min(12, selectedClip.duration)} step={0.1} value={selectedClip.fadeIn} onChange={event => changeClip(selectedTrack.id, selectedClip.id, { fadeIn: Math.min(Number(event.target.value), selectedClip.duration - selectedClip.fadeOut) })}/></div><div><label>FADE OUT <b>{selectedClip.fadeOut.toFixed(1)}s</b></label><input type="range" min={0} max={Math.min(12, selectedClip.duration)} step={0.1} value={selectedClip.fadeOut} onChange={event => changeClip(selectedTrack.id, selectedClip.id, { fadeOut: Math.min(Number(event.target.value), selectedClip.duration - selectedClip.fadeIn) })}/></div></div>
            </> : <div className="sw-empty-inspector"><span>✦</span><strong>Empty slot or no phrase selected</strong><p>Add a recording here, or select an existing phrase in the timeline. The slot tools remain available below.</p></div>}
            {selectedCategory === "vocals" && <div className="sw-tool-card vocal-tool"><span className="sw-eyebrow">FORMANT-PRESERVING OCTAVE</span><h3>Vocal harmony</h3><p>Render a true octave double while retaining the voice's formant character.</p><label>DESTINATION SLOT</label><select value={targetVocalIndex} onChange={event => setTargetVocalIndex(Number(event.target.value))}>{Array.from({ length: 8 }, (_, index) => index).filter(index => index > 0 && index !== selectedTrack.slotIndex).map(index => <option key={index} value={index}>{`Vocal ${index + 1}`}</option>)}</select><div className="sw-octave-buttons"><button disabled={busy || !selectedClip} onClick={() => void createVocalOctave(-12)}>−1 OCT</button><button disabled={busy || !selectedClip} onClick={() => void createVocalOctave(0)}>0 · DOUBLE</button><button disabled={busy || !selectedClip} onClick={() => void createVocalOctave(12)}>＋1 OCT</button></div><small>{selectedClip ? "Octave renders use Rubber Band formant preservation. The source phrase stays untouched." : "Select a vocal phrase to enable octave rendering."}</small></div>}
            {selectedCategory === "melodic" && <div className="sw-tool-card instrument-tool"><span className="sw-eyebrow">INDIAN INSTRUMENT RE-VOICE</span><h3>Instrument and pitch</h3><p>Transcribe only the IN/OUT range from the selected melodic clip, then render it into a separate instrument slot.</p><div className="sw-control-pair"><label>TRANSPOSE <b>{selectedClip ? `${selectedClip.pitchShift > 0 ? "+" : ""}${selectedClip.pitchShift} st` : "—"}</b></label><input type="range" min={-12} max={12} step={1} value={selectedClip?.pitchShift ?? 0} disabled={!selectedClip} onChange={event => { if (selectedClip) changeClip(selectedTrack.id, selectedClip.id, { pitchShift: Number(event.target.value) }); }}/></div><label>RENDER INTO SLOT</label><select value={targetInstrumentIndex} onChange={event => setTargetInstrumentIndex(Number(event.target.value))}>{Array.from({ length: 4 }, (_, index) => index).filter(index => index > 0 && index !== selectedTrack.slotIndex).map(index => <option key={index} value={index}>{`Instrument ${index + 1}`}</option>)}</select><label>INSTRUMENT CHOICE</label><select value={targetInstrumentId} onChange={event => setTargetInstrumentId(event.target.value)}>{melodyInstruments.map(instrument => <option key={instrument.id} value={instrument.id}>{instrument.name}{instrument.stand_in ? " · GM stand-in" : ""}</option>)}</select><button className="sw-tool-primary" disabled={busy || !selectedClip || !targetInstrumentTrack} onClick={() => void convertSelectedPhrase()}>✧ Render selected phrase into slot</button><small>{selectedClip ? (instruments.find(instrument => instrument.id === targetInstrumentId)?.stand_in ? "This instrument uses a General MIDI stand-in. Transcription is best from a clean, isolated melody phrase; a broad mixed stem cannot reveal a single instrument perfectly." : "The renderer keeps detected note attacks and only writes notes within the chosen instrument's playable range.") : "Select a melodic clip, then adjust IN and OUT in the range panel above."}</small></div>}
            {selectedCategory === "percussion" && <div className="sw-tool-card percussion-tool"><span className="sw-eyebrow">REAL TABLA SOUND FONT · THEKA GRID</span><h3>Tabla and rhythm</h3><p>Generate a recognisable theka from the selected taal, inside a precise song-time range and into a separate percussion slot.</p><label>GENERATE INTO SLOT</label><select value={targetPercussionIndex} onChange={event => setTargetPercussionIndex(Number(event.target.value))}>{Array.from({ length: 3 }, (_, index) => index).filter(index => index > 0 && index !== selectedTrack.slotIndex).map(index => <option key={index} value={index}>{`Percussion ${index + 1}`}</option>)}</select><label>PERCUSSION SOUND</label><select value={targetPercussionId} onChange={event => setTargetPercussionId(event.target.value)}>{percussionInstruments.map(instrument => <option key={instrument.id} value={instrument.id}>{instrument.name}{instrument.stand_in ? " · GM stand-in" : ""}</option>)}</select><div className="sw-range-card sw-percussion-range"><div className="sw-range-heading"><strong>GENERATE ONLY THIS TIMELINE RANGE</strong><span>{formatTime(Math.max(0, percussionRangeEnd - percussionRangeStart))}</span></div><div className="sw-range-inputs"><label>IN · SONG SEC<input type="number" min={0} max={899} step={0.1} value={Number(percussionRangeStart.toFixed(2))} onChange={event => setPercussionRangeStart(Math.max(0, Math.min(percussionRangeEnd - 0.5, Number(event.target.value) || 0)))}/></label><label>OUT · SONG SEC<input type="number" min={0.5} max={900} step={0.1} value={Number(percussionRangeEnd.toFixed(2))} onChange={event => setPercussionRangeEnd(Math.max(percussionRangeStart + 0.5, Math.min(900, Number(event.target.value) || percussionRangeStart + 0.5)))}/></label></div><div className="sw-range-sliders"><label>IN POINT<input aria-label="Tabla IN point" type="range" min={0} max={Math.max(0.5, Math.min(899, Math.max(audioDuration, percussionRangeEnd) - 0.5))} step={0.1} value={Math.min(percussionRangeStart, Math.max(0.5, Math.min(899, Math.max(audioDuration, percussionRangeEnd) - 0.5)))} onChange={event => setPercussionRangeStart(Math.min(Number(event.target.value), percussionRangeEnd - 0.5))}/></label><label>OUT POINT<input aria-label="Tabla OUT point" type="range" min={0.5} max={Math.min(900, Math.max(audioDuration, percussionRangeEnd))} step={0.1} value={percussionRangeEnd} onChange={event => setPercussionRangeEnd(Math.max(percussionRangeStart + 0.5, Number(event.target.value)))}/></label></div><div className="sw-range-actions"><button onClick={() => setPercussionRangeStart(Math.min(percussionRangeEnd - 0.5, Math.max(0, playhead)))}>Set IN at playhead</button><button onClick={() => setPercussionRangeEnd(Math.min(900, Math.max(percussionRangeStart + 0.5, playhead)))}>Set OUT at playhead</button></div></div><div className="sw-note-card">{currentTaal?.name ?? "Taal not analysed yet"} · {Number(activeBoard?.bpm ?? 120).toFixed(1)} BPM<small>{activeBoard?.taalSource === "manual" ? "Manual taal selected." : activeBoard?.taalSource === "auto" ? `Automatic estimate · ${Math.round((activeBoard.taalConfidence ?? 0) * 100)}% confidence.` : "SwarCraft will analyse the imported song first."} Tabla will start on the next complete taal cycle within the selected range.</small></div>{(activeBoard?.taalSource === "manual" || (activeBoard?.taalSource === "auto" && (activeBoard.taalConfidence ?? 0) < 0.80)) && <div className="sw-taal-manual"><label>{activeBoard?.taalSource === "manual" ? "MANUAL TAAL · CHANGE OR PREVIEW" : `LOW CONFIDENCE · ${Math.round((activeBoard?.taalConfidence ?? 0) * 100)}% · CHOOSE TAAL`}</label><select value={activeBoard?.taalSource === "manual" ? (activeBoard.taalId ?? "") : ""} onChange={event => { const taalId = event.target.value; if (!taalId) return; changeBoard({ taalId, taalSource: "manual" }); void playTaalPreviewSample(taalId); }}><option value="">Choose a taal · selection plays sample</option>{taals.map(taal => <option key={taal.id} value={taal.id}>{taal.name} · {taal.matras} matras</option>)}</select><small>{previewingTaalId ? `Playing ${taals.find(item => item.id === previewingTaalId)?.name ?? "taal"} sample…` : "Select any taal to hear one full cycle using the recorded tabla soundfont."}</small></div>}<button className="sw-tool-primary" disabled={busy || importing || !activeBoard?.sourceAssetId || !targetPercussionTrack} onClick={() => void generateSyncedPercussion()}>◈ Generate tabla in selected slot</button><small>Automatic taal is accepted only at 80% confidence or higher. Below that, choose a taal and listen to its sample before generating. The source slot is preserved.</small></div>}
          </> : <div className="sw-empty-inspector"><span>✦</span><strong>Select a slot</strong><p>Choose a lane to add or edit audio.</p></div>}
          <input ref={laneInputRef} type="file" accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg" hidden onChange={event => pickFile(laneInputRef.current, event.target.files?.[0] ?? null)}/>
          <input ref={replaceInputRef} type="file" accept="audio/*,.m4a,.mp3,.wav,.flac,.ogg" hidden onChange={event => pickFile(replaceInputRef.current, event.target.files?.[0] ?? null)}/>
        </aside>
      </div>

      {mixerOpen && <section className="sw-mixer-drawer"><div className="sw-mixer-heading"><div><span className="sw-eyebrow">DECK MIXER</span><h2>Soundboard levels</h2></div><button onClick={() => setMixerOpen(false)}>×</button></div><div className="sw-mixer-strips">{(["A", "B"] as DeckId[]).map(deck => { const board = project.soundboards?.find(item => item.id === deck); return <div className="sw-mixer-strip" key={deck}><b>DECK {deck}</b><strong>{board?.name}</strong><label>DECK GAIN · {Number(board?.gainDb ?? 0).toFixed(1)} dB</label><input type="range" min={-24} max={6} step={.5} value={board?.gainDb ?? 0} onChange={event => updateProject(draft => { const item = draft.soundboards?.find(value => value.id === deck); if (item) item.gainDb = Number(event.target.value); })}/></div>; })}</div></section>}

      {busy && <div className="sw-processing-bar"><div className="sw-processing-copy"><span className="sw-processing-pulse"/><strong>{job?.stage?.replaceAll("_", " ") ?? "Working"}</strong><small>{job?.status ?? "processing"}</small></div><div className="sw-processing-track"><i style={{ width: `${Math.max(4, progress)}%` }}/></div><b>{Math.round(progress)}%</b>{job?.job_id && (job.status === "queued" || job.status === "running") && <button className="sw-cancel-job" onClick={() => void cancelCurrentJob()}>Cancel</button>}</div>}
      {message && <div className="sw-toast">{message}</div>}
      <div className="sw-statusbar"><span><i/> LOCAL PROJECT · AUTO-SAVED</span><span>16 SLOTS PER DECK · CATEGORY-LOCKED EDITING</span><span>{project.tracks.filter(track => !track.isReference).reduce((sum, track) => sum + track.clips.length, 0)} CLIPS</span></div>
      {showSonicIntro && <SwarCraftIntro key={sonicIntroKey} onComplete={closeSonicIntro} />}
    </main>
  );
}
