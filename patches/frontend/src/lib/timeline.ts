import type { Clip, Project, Section, Track } from "./types";

export type SnapMode = "bar" | "beat" | "quarter" | "off";
export type TrimEdge = "head" | "tail";

export function snapTime(seconds: number, bpm: number, mode: SnapMode, numerator = 4): number {
  if (mode === "off") return Math.max(0, seconds);
  const beat = 60 / bpm;
  const unit = mode === "bar" ? beat * numerator : mode === "quarter" ? beat / 4 : beat;
  return Math.max(0, Math.round(seconds / unit) * unit);
}

export function splitClip(clip: Clip, at: number, idLeft = crypto.randomUUID(), idRight = crypto.randomUUID()): [Clip, Clip] {
  const relative = at - clip.start;
  if (relative <= 0 || relative >= clip.duration) throw new RangeError("Split must fall inside the clip");
  const rightDuration = clip.duration - relative;
  const left: Clip = {
    ...clip,
    id: idLeft,
    duration: relative,
    fadeIn: Math.min(clip.fadeIn, relative),
    fadeOut: Math.max(0, clip.fadeOut - rightDuration),
  };
  const right: Clip = {
    ...clip,
    id: idRight,
    start: at,
    offset: clip.offset + relative,
    duration: rightDuration,
    fadeIn: Math.max(0, clip.fadeIn - relative),
    fadeOut: Math.min(clip.fadeOut, rightDuration),
  };
  if (clip.midi) {
    left.midi = {
      ...clip.midi,
      notes: clip.midi.notes.filter(note => note.start < relative).map(note => {
        const crossesSplit = note.end > relative;
        const noteCut = relative - note.start;
        return {
          ...note,
          end: Math.min(note.end, relative),
          bends: crossesSplit ? note.bends.filter(point => point.time < noteCut) : note.bends,
        };
      }),
      expression: clip.midi.expression.filter(point => point.time < relative),
    };
    right.midi = {
      ...clip.midi,
      notes: clip.midi.notes.filter(note => note.end > relative).map(note => {
        const crossesSplit = note.start < relative;
        const noteCut = relative - note.start;
        return {
          ...note,
          start: crossesSplit ? 0 : note.start - relative,
          end: note.end - relative,
          bends: crossesSplit
            ? note.bends.filter(point => point.time >= noteCut).map(point => ({ ...point, time: point.time - noteCut }))
            : note.bends,
        };
      }),
      expression: clip.midi.expression.filter(point => point.time >= relative)
        .map(point => ({ ...point, time: point.time - relative })),
    };
  }
  return [left, right];
}

export function trimClip(clip: Clip, edge: TrimEdge, requested: number): Clip {
  if (edge === "head") {
    const delta = Math.max(-clip.offset, Math.min(clip.duration - 0.01, requested - clip.start));
    const next: Clip = { ...clip, start: Math.max(0, clip.start + delta), offset: clip.offset + delta,
      duration: clip.duration - delta, fadeIn: Math.max(0, clip.fadeIn - delta) };
    if (clip.midi) {
      next.midi = {
        ...clip.midi,
        notes: clip.midi.notes.filter(note => note.end > delta).map(note => {
          const cutFromNote = Math.max(0, delta - note.start);
          return { ...note, start: Math.max(0, note.start - delta), end: note.end - delta,
            bends: cutFromNote > 0 ? note.bends.filter(point => point.time >= cutFromNote)
              .map(point => ({ ...point, time: point.time - cutFromNote })) : note.bends };
        }),
        expression: clip.midi.expression.filter(point => point.time >= delta)
          .map(point => ({ ...point, time: point.time - delta })),
      };
    }
    return next;
  }
  const duration = Math.max(0.01, Math.min(requested - clip.start, clip.duration));
  const next: Clip = { ...clip, duration, fadeOut: Math.min(clip.fadeOut, duration) };
  if (clip.midi) {
    next.midi = {
      ...clip.midi,
      notes: clip.midi.notes.filter(note => note.start < duration).map(note => ({
        ...note, end: Math.min(note.end, duration),
        bends: note.bends.filter(point => point.time < Math.min(note.end, duration) - note.start),
      })),
      expression: clip.midi.expression.filter(point => point.time < duration),
    };
  }
  return next;
}

export function withOverlapCrossfades(first: Clip, second: Clip): [Clip, Clip] {
  const overlap = Math.max(0, first.start + first.duration - second.start);
  if (!overlap) return [first, second];
  return [
    { ...first, fadeOut: Math.max(first.fadeOut, Math.min(overlap, first.duration)) },
    { ...second, fadeIn: Math.max(second.fadeIn, Math.min(overlap, second.duration)) },
  ];
}

export function withTrackCrossfades(clips: Clip[]): Clip[] {
  const result = clips.map(clip => ({ ...clip }));
  const byId = new Map(result.map(clip => [clip.id, clip]));
  const ordered = [...result].sort((a, b) => a.start - b.start || a.duration - b.duration);
  for (let leftIndex = 0; leftIndex < ordered.length; leftIndex += 1) {
    const left = ordered[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < ordered.length; rightIndex += 1) {
      const right = ordered[rightIndex];
      const overlap = Math.min(left.start + left.duration, right.start + right.duration) - right.start;
      if (overlap <= 0) break;
      if (left.muted || right.muted) continue;
      const [fadedLeft, fadedRight] = withOverlapCrossfades(left, right);
      Object.assign(byId.get(left.id)!, fadedLeft);
      Object.assign(byId.get(right.id)!, fadedRight);
    }
  }
  for (const clip of result) {
    const combined = clip.fadeIn + clip.fadeOut;
    if (combined > clip.duration) {
      const factor = clip.duration / combined;
      clip.fadeIn *= factor;
      clip.fadeOut *= factor;
    }
  }
  return result;
}

export function mergeClips(clips: Clip[]): Clip {
  if (clips.length < 2) throw new RangeError("Select at least two clips to merge");
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const source = sorted[0];
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1];
    const current = sorted[index];
    const touches = Math.abs(previous.start + previous.duration - current.start) < 0.005;
    const sourceContinuous = previous.assetId === current.assetId &&
      Math.abs(previous.offset + previous.duration - current.offset) < 0.005;
    if (!touches || !sourceContinuous || current.midi || source.midi) {
      throw new Error("Glue requires adjacent sections of the same source audio asset; MIDI clips are rendered separately.");
    }
  }
  return { ...source, id: crypto.randomUUID(), duration: sorted.reduce((sum, clip) => sum + clip.duration, 0),
    fadeOut: sorted[sorted.length - 1].fadeOut };
}

export function setFade(clip: Clip, edge: TrimEdge, seconds: number): Clip {
  const value = Math.max(0, Math.min(clip.duration, seconds));
  return edge === "head"
    ? { ...clip, fadeIn: Math.min(value, clip.duration - clip.fadeOut) }
    : { ...clip, fadeOut: Math.min(value, clip.duration - clip.fadeIn) };
}

export function updateTrack(project: Project, trackId: string, update: (track: Track) => Track): Project {
  return { ...project, tracks: project.tracks.map(track => track.id === trackId ? update(track) : track) };
}

export function updateClip(project: Project, trackId: string, clipId: string, update: (clip: Clip) => Clip): Project {
  return updateTrack(project, trackId, track => ({ ...track,
    clips: track.clips.map(clip => clip.id === clipId ? update(clip) : clip),
  }));
}

export function replaceClip(project: Project, trackId: string, clipId: string, clips: Clip[]): Project {
  return updateTrack(project, trackId, track => ({ ...track,
    clips: track.clips.flatMap(clip => clip.id === clipId ? clips : [clip]),
  }));
}

export function clipEnd(clip: Clip): number { return clip.start + clip.duration; }
export function projectLength(project: Project, matrasPerBar = 4): number {
  if (!Number.isInteger(matrasPerBar) || matrasPerBar < 1) throw new RangeError("matrasPerBar must be a positive integer");
  const contentEnd = Math.max(0, ...project.tracks.flatMap(track => track.clips.map(clipEnd)),
    project.sections.length ? Math.max(...project.sections.map(section => section.endBar)) * matrasPerBar * 60 / project.bpm : 0);
  return Math.min(900, Math.max(300, contentEnd));
}
export function addSection(project: Project, section: Section): Project {
  return { ...project, sections: [...project.sections.filter(item => item.id !== section.id), section] };
}
