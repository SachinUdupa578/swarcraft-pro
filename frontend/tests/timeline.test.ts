import { describe, expect, it } from "vitest";
import type { Clip } from "../src/lib/types";
import { mergeClips, setFade, snapTime, splitClip, trimClip, withTrackCrossfades } from "../src/lib/timeline";

function audioClip(overrides: Partial<Clip> = {}): Clip {
  return {
    id: "clip-a", assetId: "asset-a", start: 4, offset: 0, duration: 10,
    gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null,
    ...overrides,
  };
}

describe("non-destructive timeline operations", () => {
  it("splits audio clips while preserving source offsets and fade envelopes", () => {
    const original = audioClip({ offset: 12, fadeIn: 3, fadeOut: 3 });
    const [left, right] = splitClip(original, 12, "left", "right");
    expect(left).toMatchObject({ start: 4, duration: 8, offset: 12, fadeIn: 3, fadeOut: 1 });
    expect(right).toMatchObject({ start: 12, duration: 2, offset: 20, fadeIn: 0, fadeOut: 2 });
  });

  it("splits note bends and expression points into clip-relative timelines", () => {
    const original = audioClip({ midi: {
      instrumentId: "sitar",
      notes: [{ start: 1, end: 8, pitch: 60, velocity: 90,
        bends: [{ time: 0.5, semitones: 1 }, { time: 3, semitones: 4 }, { time: 5, semitones: 2 }] }],
      expression: [{ time: 1, value: 80 }, { time: 5, value: 100 }, { time: 9, value: 64 }],
    } });
    const [left, right] = splitClip(original, 8, "left", "right");
    expect(left.midi?.notes[0]).toMatchObject({ start: 1, end: 4 });
    expect(left.midi?.notes[0].bends).toEqual([{ time: 0.5, semitones: 1 }]);
    expect(right.midi?.notes[0]).toMatchObject({ start: 0, end: 4 });
    expect(right.midi?.notes[0].bends).toEqual([
      { time: 0, semitones: 4 }, { time: 2, semitones: 2 },
    ]);
    expect(left.midi?.expression).toEqual([{ time: 1, value: 80 }]);
    expect(right.midi?.expression).toEqual([{ time: 1, value: 100 }, { time: 5, value: 64 }]);
  });

  it("trims a clip head and shifts notes, bends, expression, and source offset", () => {
    const original = audioClip({ offset: 2, midi: {
      instrumentId: "sitar",
      notes: [{ start: 1, end: 7, pitch: 62, velocity: 90,
        bends: [{ time: 1, semitones: 2 }, { time: 4, semitones: 5 }] }],
      expression: [{ time: 2, value: 80 }, { time: 6, value: 100 }],
    } });
    const trimmed = trimClip(original, "head", 8);
    expect(trimmed).toMatchObject({ start: 8, offset: 6, duration: 6 });
    expect(trimmed.midi?.notes[0]).toMatchObject({ start: 0, end: 3 });
    expect(trimmed.midi?.notes[0].bends).toEqual([{ time: 1, semitones: 5 }]);
    expect(trimmed.midi?.expression).toEqual([{ time: 2, value: 100 }]);
  });

  it("trims the tail and removes MIDI events beyond the new clip end", () => {
    const original = audioClip({ midi: {
      instrumentId: "sitar",
      notes: [{ start: 1, end: 9, pitch: 60, velocity: 90,
        bends: [{ time: 1, semitones: 1 }, { time: 6, semitones: 3 }] }],
      expression: [{ time: 2, value: 80 }, { time: 8, value: 100 }],
    } });
    const trimmed = trimClip(original, "tail", 10);
    expect(trimmed.duration).toBe(6);
    expect(trimmed.midi?.notes[0].end).toBe(6);
    expect(trimmed.midi?.notes[0].bends).toEqual([{ time: 1, semitones: 1 }]);
    expect(trimmed.midi?.expression).toEqual([{ time: 2, value: 80 }]);
  });

  it("glues contiguous source sections without changing the underlying source range", () => {
    const first = audioClip({ id: "one", start: 0, offset: 0, duration: 4, fadeOut: 0.5 });
    const second = audioClip({ id: "two", start: 4, offset: 4, duration: 3, fadeIn: 0.5, fadeOut: 0.2 });
    const merged = mergeClips([second, first]);
    expect(merged).toMatchObject({ assetId: "asset-a", start: 0, offset: 0, duration: 7, fadeOut: 0.2 });
    expect(merged.id).not.toBe(first.id);
  });

  it("sets fades within the clip duration without allowing them to overlap", () => {
    const faded = setFade(audioClip({ duration: 5 }), "head", 4);
    expect(faded.fadeIn).toBe(4);
    expect(setFade(faded, "tail", 4).fadeOut).toBe(1);
  });


  it("applies automatic equal-power-intent overlap fade envelopes to adjacent clips", () => {
    const first = audioClip({ id: "first", start: 0, duration: 5 });
    const second = audioClip({ id: "second", start: 4, duration: 4 });
    const [fadedFirst, fadedSecond] = withTrackCrossfades([first, second]);
    expect(fadedFirst.fadeOut).toBe(1);
    expect(fadedSecond.fadeIn).toBe(1);
  });

  it("snaps to the selected taal-cycle bar grid", () => {
    expect(snapTime(11, 120, "bar", 16)).toBe(8);
    expect(snapTime(1.1, 120, "beat")).toBe(1);
    expect(snapTime(0.2, 120, "quarter")).toBe(0.25);
    expect(snapTime(1.234, 120, "off")).toBe(1.234);
  });
});
