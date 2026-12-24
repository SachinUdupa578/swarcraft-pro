"""Shared Pydantic v2 project and clip contracts (all musical timeline times are seconds)."""
from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator


MAX_AUDIO_SECONDS = 900.0
TAAL_MATRAS = {
    "teentaal": 16, "keherva": 8, "dadra": 6, "rupak": 7,
    "jhaptaal": 10, "ektaal": 12, "adi": 8,
}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class BendPoint(StrictModel):
    time: float = Field(ge=0)
    semitones: float = Field(ge=-12, le=12)


class ExpressionPoint(StrictModel):
    time: float = Field(ge=0)
    value: int = Field(ge=0, le=127)


class MidiNote(StrictModel):
    start: float = Field(ge=0)
    end: float = Field(gt=0)
    pitch: int = Field(ge=0, le=127)
    velocity: int = Field(default=96, ge=1, le=127)
    bol: str | None = None
    bends: list[BendPoint] = Field(default_factory=list)

    @model_validator(mode="after")
    def ordered_times(self) -> "MidiNote":
        if self.end <= self.start:
            raise ValueError("MIDI note end must be after start")
        if any(a.time > b.time for a, b in zip(self.bends, self.bends[1:])):
            raise ValueError("bend points must be time ordered")
        if any(point.time > self.end - self.start + 1e-6 for point in self.bends):
            raise ValueError("bend points must fit inside their MIDI note")
        return self


class MidiData(StrictModel):
    instrumentId: str
    notes: list[MidiNote] = Field(default_factory=list)
    expression: list[ExpressionPoint] = Field(default_factory=list)


class Clip(StrictModel):
    id: str
    assetId: str
    start: float = Field(ge=0)
    offset: float = Field(default=0, ge=0)
    duration: float = Field(gt=0, le=900)
    gainDb: float = Field(default=0, ge=-60, le=6)
    fadeIn: float = Field(default=0, ge=0)
    fadeOut: float = Field(default=0, ge=0)
    pitchShift: int = Field(default=0, ge=-12, le=12)
    muted: bool = False
    midi: MidiData | None = None

    @model_validator(mode="after")
    def fades_fit(self) -> "Clip":
        if self.fadeIn + self.fadeOut > self.duration:
            raise ValueError("combined fades cannot exceed clip duration")
        if self.start + self.duration > MAX_AUDIO_SECONDS + 1e-6:
            raise ValueError("clip end cannot exceed the 15-minute project limit")
        if self.midi:
            for note in self.midi.notes:
                if note.end > self.duration + 1e-6:
                    raise ValueError("MIDI notes must fit inside their clip duration")
            if any(point.time > self.duration + 1e-6 for point in self.midi.expression):
                raise ValueError("MIDI expression points must fit inside their clip duration")
        return self


class Effect(StrictModel):
    type: Literal["eq3", "reverb", "delay", "compressor"]
    enabled: bool = True
    parameters: dict[str, float | str | bool] = Field(default_factory=dict)


class Soundboard(StrictModel):
    id: Literal["A", "B"]
    name: str = Field(min_length=1, max_length=60)
    bpm: float = Field(default=120, ge=40, le=240)
    beatOffset: float = Field(default=0, ge=0, le=MAX_AUDIO_SECONDS)
    taalId: str | None = None
    taalConfidence: float | None = Field(default=None, ge=0, le=1)
    taalSource: Literal["auto", "manual", "pending"] = "pending"
    sourceAssetId: str | None = None
    sourceFilename: str | None = None
    gainDb: float = Field(default=0, ge=-36, le=6)


class Track(StrictModel):
    id: str
    name: str
    type: Literal["vocals", "melodic", "percussion", "drone", "bass", "recording", "other"]
    gainDb: float = Field(default=0, ge=-60, le=6)
    pan: float = Field(default=0, ge=-1, le=1)
    mute: bool = False
    solo: bool = False
    arm: bool = False
    fx: list[Effect] = Field(default_factory=list)
    clips: list[Clip] = Field(default_factory=list)
    deckId: Literal["A", "B"] | None = "A"
    slotCategory: Literal["vocals", "melodic", "percussion", "bass"] | None = None
    slotIndex: int | None = Field(default=None, ge=0, le=7)
    instrumentId: str | None = None
    isReference: bool = False


class Section(StrictModel):
    id: str
    kind: Literal["intro", "verse", "chorus", "bridge", "outro"]
    startBar: int = Field(ge=0)
    endBar: int = Field(gt=0)

    @model_validator(mode="after")
    def valid_range(self) -> "Section":
        if self.endBar <= self.startBar:
            raise ValueError("section endBar is exclusive and must exceed startBar")
        return self


class Project(StrictModel):
    id: str
    name: str = Field(min_length=1, max_length=120)
    bpm: float = Field(default=120, ge=20, le=300)
    beatOffset: float = Field(default=0, ge=0)
    tonic: int = Field(default=60, ge=0, le=127)
    ragaId: str | None = None
    taalId: str | None = None
    tracks: list[Track] = Field(default_factory=list)
    sections: list[Section] = Field(default_factory=list)
    soundboards: list[Soundboard] = Field(default_factory=lambda: [
        Soundboard(id="A", name="Soundboard A"), Soundboard(id="B", name="Soundboard B")
    ])
    crossfader: float = Field(default=0, ge=-1, le=1)

    @model_validator(mode="after")
    def project_fits_audio_limit(self) -> "Project":
        if self.beatOffset > MAX_AUDIO_SECONDS:
            raise ValueError("beatOffset cannot exceed the 15-minute project limit")
        if self.taalId and self.taalId not in TAAL_MATRAS:
            raise ValueError(f"Unknown taalId: {self.taalId}")
        if self.sections:
            matras_per_bar = TAAL_MATRAS.get(self.taalId or "", 4)
            latest_bar = max(section.endBar for section in self.sections)
            section_end = latest_bar * matras_per_bar * 60.0 / self.bpm
            if section_end > MAX_AUDIO_SECONDS + 1e-6:
                raise ValueError("sections cannot extend beyond the 15-minute project limit")
        return self


class ProjectCreate(StrictModel):
    name: str = Field(default="Untitled Session", min_length=1, max_length=120)
    bpm: float = Field(default=120, ge=20, le=300)
    tonic: int = Field(default=60, ge=0, le=127)


class ProjectUpdate(Project):
    """Complete project replacement used by the autosave endpoint."""


class JobCreate(StrictModel):
    project_id: str
    asset_id: str | None = None


class AnalyzeRequest(StrictModel):
    asset_id: str


class SeparationRequest(StrictModel):
    project_id: str
    asset_id: str
    quality: Literal["fast", "best"] | None = None
    deck_id: Literal["A", "B"] = "A"


class VocalOctaveRequest(StrictModel):
    project_id: str
    asset_id: str
    semitones: Literal[-12, 12]


class MelodyRequest(StrictModel):
    project_id: str
    asset_id: str
    instrument_id: str = "sitar"
    tonic: int = Field(default=60, ge=0, le=127)
    target_track_id: str | None = None
    start_seconds: float = Field(default=0.0, ge=0, le=MAX_AUDIO_SECONDS)


class RenderRequest(StrictModel):
    project_id: str
    instrument_id: str
    notes: list[MidiNote]
    expression: list[ExpressionPoint] = Field(default_factory=list)
    tonic: int = Field(default=60, ge=0, le=127)
    output_name: str = "instrument-render"

    @model_validator(mode="after")
    def render_fits_audio_limit(self) -> "RenderRequest":
        if any(note.end > MAX_AUDIO_SECONDS for note in self.notes):
            raise ValueError("MIDI notes cannot extend beyond 15 minutes")
        if any(point.time > MAX_AUDIO_SECONDS for point in self.expression):
            raise ValueError("MIDI expression cannot extend beyond 15 minutes")
        return self


class TaalRequest(StrictModel):
    project_id: str
    taal_id: str
    instrument_id: str = "tabla"
    target_track_id: str | None = None
    start_seconds: float = Field(default=0, ge=0, le=MAX_AUDIO_SECONDS)
    duration_seconds: float | None = Field(default=None, ge=0.12, le=MAX_AUDIO_SECONDS)
    bpm: float = Field(ge=20, le=300)
    bars: int = Field(default=4, ge=1, le=256)
    sections: list[Section] = Field(default_factory=list)
    tonic: int = Field(default=60, ge=0, le=127)
    variation: bool = False
    tihai: dict[str, int] | None = None

    @model_validator(mode="after")
    def taal_generation_fits_audio_limit(self) -> "TaalRequest":
        if self.taal_id not in TAAL_MATRAS:
            raise ValueError(f"Unknown taal_id: {self.taal_id}")
        matras = TAAL_MATRAS[self.taal_id]
        total_seconds = self.duration_seconds if self.duration_seconds is not None else self.bars * matras * 60.0 / self.bpm
        if total_seconds > MAX_AUDIO_SECONDS + 1e-6:
            raise ValueError("generated taal cannot exceed the 15-minute project limit")
        if self.start_seconds + total_seconds > MAX_AUDIO_SECONDS + 1e-6:
            raise ValueError("generated taal clip cannot extend beyond the 15-minute project limit")
        if any(section.endBar > self.bars for section in self.sections):
            raise ValueError("taal sections must fit within the requested bar count")
        return self


class TaalPreviewRequest(StrictModel):
    taal_id: str
    bpm: float = Field(default=120, ge=40, le=240)

    @model_validator(mode="after")
    def valid_preview_taal(self) -> "TaalPreviewRequest":
        if self.taal_id not in TAAL_MATRAS:
            raise ValueError(f"Unknown taal_id: {self.taal_id}")
        return self


class EncodeRequest(StrictModel):
    project_id: str
    asset_id: str
    format: Literal["wav24", "mp3_320", "stems_zip"] = "wav24"
    loop_start: float | None = Field(default=None, ge=0)
    loop_end: float | None = Field(default=None, gt=0)
    stems: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def valid_loop(self) -> "EncodeRequest":
        if self.loop_start is not None and self.loop_end is not None and self.loop_end <= self.loop_start:
            raise ValueError("loop_end must be after loop_start")
        if (self.loop_start is None) != (self.loop_end is None):
            raise ValueError("loop_start and loop_end must be supplied together")
        if self.loop_end is not None and self.loop_end > MAX_AUDIO_SECONDS:
            raise ValueError("export loop cannot exceed the 15-minute project limit")
        return self
