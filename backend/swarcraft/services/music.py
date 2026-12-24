"""MIDI note mapping and FluidSynth CLI rendering; no browser instrument synthesis."""
from __future__ import annotations

import math
import shutil
import subprocess
from pathlib import Path
from typing import Iterable

import mido

from swarcraft.services.catalogue import instrument as get_instrument


def pitch_bend_value(semitones: float) -> int:
    """Map semitone deviation around the default 8192 center to a +/-12 st range."""
    return max(0, min(16383, 8192 + round(float(semitones) / 12.0 * 8192)))


def normalize_pitch(pitch: int, playable_range: Iterable[int]) -> int:
    low, high = (int(value) for value in playable_range)
    if low < 0 or high > 127 or low > high:
        raise ValueError("playable range must be within MIDI 0..127")
    candidate = int(pitch)
    while candidate < low:
        candidate += 12
    while candidate > high:
        candidate -= 12
    if candidate < low or candidate > high:
        raise ValueError("pitch cannot be shifted into instrument range by octave transposition")
    return candidate


def split_glide_points(points: list[dict], base_pitch: int, playable_range: Iterable[int]) -> list[dict]:
    """Split an over-wide glide into adjacent notes, preserving every bounded bend point."""
    low, high = (int(v) for v in playable_range)
    if not points:
        return []
    ordered = sorted(points, key=lambda item: float(item["time"]))
    output: list[dict] = []
    segment_pitch = normalize_pitch(base_pitch, (low, high))
    segment_start = float(ordered[0]["time"])
    segment_bends: list[dict] = []
    for point in ordered:
        target = float(point["semitones"])
        if abs(target) <= 12:
            segment_bends.append({"time": float(point["time"]), "semitones": target})
            continue
        octave_delta = math.copysign(12.0, target)
        while abs(target) > 12:
            target -= octave_delta
            segment_bends.append({"time": float(point["time"]), "semitones": octave_delta})
            output.append({"start": segment_start, "pitch": segment_pitch, "bends": segment_bends})
            segment_pitch = normalize_pitch(segment_pitch + int(octave_delta), (low, high))
            segment_start = float(point["time"])
            segment_bends = [{"time": float(point["time"]), "semitones": target}]
    output.append({"start": segment_start, "pitch": segment_pitch, "bends": segment_bends})
    return output


def map_meend_contour(note: dict, contour_points: list[dict], playable_range: Iterable[int]) -> list[dict]:
    """Convert absolute MIDI-pitch contour samples into bounded monophonic note bends.

    A new MIDI note segment is started whenever the contour leaves the configured
    +/-12-semitone bend window. Bend timestamps are relative to each new note.
    """
    low, high = (int(value) for value in playable_range)
    original_start = float(note["start"])
    original_end = float(note["end"])
    segment_start = original_start
    segment_pitch = normalize_pitch(int(note["pitch"]), (low, high))
    segment_bends: list[dict] = []
    result: list[dict] = []
    for sample in sorted(contour_points, key=lambda value: float(value["time"])):
        absolute_time = float(sample["time"])
        if absolute_time < original_start or absolute_time >= original_end:
            continue
        target_pitch = float(sample["midi"])
        deviation = target_pitch - segment_pitch
        while abs(deviation) > 12.0:
            direction = 12 if deviation > 0 else -12
            next_pitch = normalize_pitch(segment_pitch + direction, (low, high))
            if next_pitch == segment_pitch:
                deviation = max(-12.0, min(12.0, deviation))
                break
            if absolute_time > segment_start:
                result.append({**note, "start": segment_start, "end": absolute_time,
                               "pitch": segment_pitch, "bends": segment_bends})
            segment_start = absolute_time
            segment_pitch = next_pitch
            segment_bends = []
            deviation = target_pitch - segment_pitch
        segment_bends.append({"time": round(absolute_time - segment_start, 4),
                              "semitones": round(max(-12.0, min(12.0, deviation)), 3)})
    if original_end > segment_start:
        result.append({**note, "start": segment_start, "end": original_end,
                       "pitch": segment_pitch, "bends": segment_bends})
    return result


def _set_pitch_bend_range(track: mido.MidiTrack, channel: int) -> None:
    track.append(mido.Message("control_change", channel=channel, control=101, value=0, time=0))
    track.append(mido.Message("control_change", channel=channel, control=100, value=0, time=0))
    track.append(mido.Message("control_change", channel=channel, control=6, value=12, time=0))
    track.append(mido.Message("control_change", channel=channel, control=38, value=0, time=0))
    track.append(mido.Message("control_change", channel=channel, control=101, value=127, time=0))
    track.append(mido.Message("control_change", channel=channel, control=100, value=127, time=0))


def notes_to_midi(
    notes: list[dict],
    instrument_id: str,
    output_path: Path,
    bpm: float = 120,
    pitch_shift: int = 0,
    expression: list[dict] | None = None,
) -> Path:
    if not 20 <= bpm <= 300:
        raise ValueError("BPM must be between 20 and 300")
    info = get_instrument(instrument_id)
    supports_bend = bool(info.get("supports_bend", False))
    low, high = info.get("playable_range", [0, 127])
    midi_file = mido.MidiFile(ticks_per_beat=480)
    track = mido.MidiTrack()
    midi_file.tracks.append(track)
    channel = int(info.get("midi_channel", 9 if info.get("type") == "percussion" else 0))
    microseconds = round(60_000_000 / bpm)
    track.append(mido.MetaMessage("set_tempo", tempo=microseconds, time=0))
    bank_msb, bank_lsb = divmod(int(info.get("bank", 0)), 128)
    track.append(mido.Message("control_change", channel=channel, control=0, value=min(127, bank_msb), time=0))
    track.append(mido.Message("control_change", channel=channel, control=32, value=min(127, bank_lsb), time=0))
    track.append(mido.Message("program_change", channel=channel, program=int(info["program"]) % 128, time=0))
    if supports_bend and channel != 9:
        _set_pitch_bend_range(track, channel)
    ticks_per_second = midi_file.ticks_per_beat * bpm / 60
    events: list[tuple[int, int, mido.Message]] = []
    bend_intervals: list[tuple[int, float, float]] = []
    note_intervals: list[tuple[int, float, float]] = []
    for note_index, raw in enumerate(notes):
        start = float(raw["start"])
        end = float(raw["end"])
        if end <= start:
            raise ValueError("MIDI note end must follow start")
        pitch = normalize_pitch(int(raw["pitch"]) + pitch_shift, (low, high))
        velocity = max(1, min(127, int(raw.get("velocity", 96))))
        start_tick = round(start * ticks_per_second)
        end_tick = round(end * ticks_per_second)
        bends = raw.get("bends", []) if supports_bend and channel != 9 else []
        note_intervals.append((note_index, start, end))
        if bends:
            bend_intervals.append((note_index, start, end))
        previous_bend_time = -1.0
        note_duration = end - start
        for bend in bends:
            relative_time = float(bend["time"])
            semitones = float(bend["semitones"])
            # Pitch trackers and MIDI note boundaries are sampled on different
            # frame grids. Accept only tiny edge drift, clamp it to the note
            # boundary, and reject genuinely absolute/outside timestamps.
            if relative_time < -0.002 or relative_time > note_duration + 0.02:
                raise ValueError(
                    f"MIDI bend time {relative_time:.4f}s is outside note duration {note_duration:.4f}s; "
                    "bend points must be relative to their note"
                )
            relative_time = min(note_duration, max(0.0, relative_time))
            if relative_time < previous_bend_time - 1e-6:
                raise ValueError("MIDI bend points must be time ordered")
            if not -12.0 <= semitones <= 12.0:
                raise ValueError("MIDI bend values must stay within the configured +/-12 semitone range")
            bend["time"] = relative_time
            previous_bend_time = relative_time
        events.append((start_tick, 2, mido.Message("note_on", channel=channel, note=pitch, velocity=velocity)))
        events.append((end_tick, 0, mido.Message("note_off", channel=channel, note=pitch, velocity=0)))
        for bend in bends:
            when = round((start + float(bend["time"])) * ticks_per_second)
            value = pitch_bend_value(float(bend["semitones"]))
            events.append((when, 1, mido.Message("pitchwheel", channel=channel, pitch=value - 8192)))
        if bends:
            events.append((end_tick, 1, mido.Message("pitchwheel", channel=channel, pitch=0)))
    # MIDI 1.0 pitch bend is channel-wide. Reject any overlap with a bent note
    # rather than silently applying one note's meend to another sounding note.
    for bent_index, bend_start, bend_end in bend_intervals:
        if any(index != bent_index and start < bend_end - 1e-9 and end > bend_start + 1e-9
               for index, start, end in note_intervals):
            raise ValueError("Overlapping notes during meend require separate MIDI channels; clips are monophonic")
    if channel != 9:
        previous_expression_time = -1.0
        for point in expression or []:
            expression_time = float(point["time"])
            if expression_time < 0:
                raise ValueError("MIDI expression timestamps cannot be negative")
            if expression_time < previous_expression_time:
                raise ValueError("MIDI expression points must be time ordered")
            previous_expression_time = expression_time
            when = round(expression_time * ticks_per_second)
            cc_value = max(0, min(127, int(point["value"])))
            events.append((when, 1, mido.Message("control_change", channel=channel, control=11, value=cc_value)))
    events.sort(key=lambda event: (event[0], event[1]))
    previous_tick = 0
    for tick, _, message in events:
        message.time = max(0, tick - previous_tick)
        track.append(message)
        previous_tick = tick
    track.append(mido.MetaMessage("end_of_track", time=1))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    midi_file.save(output_path)
    return output_path


def render_midi(midi_path: Path, wav_path: Path, instrument_id: str) -> Path:
    fluidsynth = shutil.which("fluidsynth")
    if fluidsynth is None:
        raise RuntimeError("FluidSynth CLI is unavailable; MIDI cannot be rendered")
    info = get_instrument(instrument_id)
    soundfont = Path(str(info["file"]))
    from swarcraft.core.config import get_settings
    if not soundfont.is_absolute():
        soundfont = get_settings().soundfont_directory / soundfont
    if not soundfont.is_file():
        if instrument_id == "tabla":
            raise RuntimeError(
                "The dedicated Tabla.sf2 sample bank is missing. Run the SwarCraft instrument/percussion repair installer again to download it."
            )
        # Prefer the pinned GeneralUser bank installed by the sound-library
        # update. The environment-configured bank is the last-resort fallback.
        generaluser = get_settings().soundfont_directory / "GeneralUser-GS.sf2"
        soundfont = generaluser if generaluser.is_file() else get_settings().soundfont_path
    if not soundfont.is_file() or soundfont.suffix.lower() not in {".sf2", ".sf3"}:
        raise RuntimeError("No usable .sf2/.sf3 SoundFont is configured")
    wav_path.parent.mkdir(parents=True, exist_ok=True)
    command = [fluidsynth, "-ni", "-q", "-F", str(wav_path), "-r", "48000", str(soundfont), str(midi_path)]
    completed = subprocess.run(command, check=False, capture_output=True, text=True, timeout=180)
    if completed.returncode != 0 or not wav_path.is_file() or wav_path.stat().st_size <= 44:
        raise RuntimeError(f"FluidSynth render failed: {(completed.stderr or completed.stdout)[-1200:]}")
    return wav_path
