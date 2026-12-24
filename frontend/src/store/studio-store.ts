"use client";

import { create } from "zustand";
import { temporal } from "zundo";
import { immer } from "zustand/middleware/immer";
import type { Clip, Project, Section, Track } from "@/lib/types";

interface StudioState {
  project: Project | null;
  selectedTrackId: string | null;
  selectedClipIds: string[];
  activePanel: "mixer" | "swara" | "fx";
  tool: "select" | "move" | "trim";
  playhead: number;
  loop: { start: number; end: number } | null;
  duration: number;
  zoom: number;
  snap: "bar" | "beat" | "quarter" | "off";
  setProject: (project: Project | null) => void;
  patchProject: (update: (project: Project) => void) => void;
  setSelection: (trackId: string | null, clipIds: string[]) => void;
  setPanel: (panel: StudioState["activePanel"]) => void;
  setTool: (tool: StudioState["tool"]) => void;
  setPlayhead: (time: number) => void;
  setLoop: (loop: StudioState["loop"]) => void;
  setZoom: (zoom: number) => void;
  setSnap: (snap: StudioState["snap"]) => void;
  addTrack: (track: Track) => void;
  addClip: (trackId: string, clip: Clip) => void;
  updateClip: (trackId: string, clipId: string, change: Partial<Clip>) => void;
  setSections: (sections: Section[]) => void;
}

export const useStudioStore = create<StudioState>()(temporal(immer((set) => ({
  project: null,
  selectedTrackId: null,
  selectedClipIds: [],
  activePanel: "mixer",
  tool: "select",
  playhead: 0,
  loop: null,
  duration: 300,
  zoom: 1,
  snap: "bar",
  setProject: project => set(state => {
    state.project = project;
    const selectedTrack = project?.tracks.find(track => track.id === state.selectedTrackId);
    state.selectedTrackId = selectedTrack?.id ?? project?.tracks[0]?.id ?? null;
    const selected = project?.tracks.find(track => track.id === state.selectedTrackId);
    state.selectedClipIds = state.selectedClipIds.filter(id => selected?.clips.some(clip => clip.id === id));
  }),
  patchProject: update => set(state => { if (state.project) update(state.project); }),
  setSelection: (trackId, clipIds) => set(state => { state.selectedTrackId = trackId; state.selectedClipIds = clipIds; }),
  setPanel: activePanel => set(state => { state.activePanel = activePanel; }),
  setTool: tool => set(state => { state.tool = tool; }),
  setPlayhead: time => set(state => { state.playhead = Math.max(0, time); }),
  setLoop: loop => set(state => { state.loop = loop; }),
  setZoom: zoom => set(state => { state.zoom = Math.max(0.2, Math.min(20, zoom)); }),
  setSnap: snap => set(state => { state.snap = snap; }),
  addTrack: track => set(state => { state.project?.tracks.push(track); }),
  addClip: (trackId, clip) => set(state => { state.project?.tracks.find(track => track.id === trackId)?.clips.push(clip); }),
  updateClip: (trackId, clipId, change) => set(state => {
    const clip = state.project?.tracks.find(track => track.id === trackId)?.clips.find(item => item.id === clipId);
    if (clip) Object.assign(clip, change);
  }),
  setSections: sections => set(state => { if (state.project) state.project.sections = sections; }),
})), {
  limit: 50,
  partialize: state => ({ project: state.project }),
}));

export function undoStudio(): void { useStudioStore.temporal.getState().undo(); }
export function redoStudio(): void { useStudioStore.temporal.getState().redo(); }
