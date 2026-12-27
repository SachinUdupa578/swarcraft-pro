<div align="center">

# SwarCraft Pro

### An AI-powered Indian music production and remix workstation

**Separate · Arrange · Transform · Remix**

<p>
  <img src="https://img.shields.io/badge/AI-Audio%20Processing-7C3AED?style=for-the-badge" alt="AI Audio Processing"/>
  <img src="https://img.shields.io/badge/Music-Production-C026D3?style=for-the-badge" alt="Music Production"/>
  <img src="https://img.shields.io/badge/Focus-Indian%20Music-D97706?style=for-the-badge" alt="Indian Music"/>
  <img src="https://img.shields.io/badge/Deployment-Docker-2563EB?style=for-the-badge" alt="Docker"/>
</p>

<p>
  <b>Turn a song into a creative workspace.</b><br/>
  Build covers and remixes with stem separation, phrase-level editing, vocal transformations,<br/>
  Indian instrument workflows, and a dual-deck arrangement studio.
</p>

</div>

---

## 🎧 Overview

**SwarCraft Pro** is an AI-assisted music production studio designed to make song covers and remixes more expressive and hands-on. Instead of treating an uploaded track as a single, fixed audio file, SwarCraft Pro turns it into an editable arrangement where vocals, percussion, bass, and other musical layers can be auditioned, rearranged, transformed, and mixed.

The workstation combines AI-assisted audio processing with a timeline-based editing environment. Users can work with two independent decks, build layered arrangements, reshape vocal phrases, render melodic phrases through SoundFont instruments, and export their work.

Its focus on Indian music brings together instrument catalogues, raga and taal references, and phrase-to-instrument workflows alongside familiar remix-production tools.

## ✨ Core Features

<table>
<tr>
<td width="50%" valign="top">

### 🎚️ Dual-Deck Studio
- Independent Deck A and Deck B playback.
- Separate play, pause, and stop controls.
- Run both decks together for layered playback.
- Live mixer controls and master-spectrum feedback.

</td>
<td width="50%" valign="top">

### 🧩 AI Stem Separation
- Separate a song into vocals, percussion, bass, and other.
- Audition individual stems or restore the full mix.
- Keep separated audio aligned for arrangement.
- Export aligned stems for further production.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎼 Phrase-Level Arrangement
- Edit audio and MIDI clips on a timeline.
- Split, trim, glue, move, copy, and fade clips.
- Organize vocals, melody, percussion, bass, and pads into lanes.
- Work with multiple independent slots per lane family.

</td>
<td width="50%" valign="top">

### 🎙️ Vocal Transformation
- Create higher- and lower-octave vocal layers.
- Apply formant-preserving pitch processing.
- Place selected vocal phrases into the arrangement.
- Keep transformed phrases separate from the source.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🪈 Indian Instrument Workflows
- Work with instrument and SoundFont catalogues.
- Transcribe suitable melodic phrases into MIDI.
- Render MIDI phrases through selected instruments.
- Explore raga and taal references in the project data.

</td>
<td width="50%" valign="top">

### 💾 Project & Session Management
- Maintain separate projects for different songs.
- Save and switch between arrangement sessions.
- Import audio and record additional takes.
- Export project audio and aligned stem assets.

</td>
</tr>
</table>

## 🎛️ Production Workflow

```mermaid
flowchart TD
    A["Import a song"] --> B["Decode and prepare audio"]
    B --> C["AI stem separation"]
    C --> D["Vocals · Percussion · Bass · Other"]
    D --> E["Audition and select phrases"]
    E --> F["Arrange clips across timeline lanes"]
    F --> G["Transform vocals or render melodic phrases"]
    G --> H["Mix with independent Deck A / Deck B"]
    H --> I["Export the arrangement"]

    style A fill:#312E81,stroke:#818CF8,color:#FFFFFF
    style C fill:#581C87,stroke:#C084FC,color:#FFFFFF
    style F fill:#164E63,stroke:#67E8F9,color:#FFFFFF
    style G fill:#7C2D12,stroke:#FDBA74,color:#FFFFFF
    style H fill:#831843,stroke:#F9A8D4,color:#FFFFFF
    style I fill:#14532D,stroke:#86EFAC,color:#FFFFFF
```

## 🧠 Audio & Arrangement Capabilities

### Stem-based editing

SwarCraft Pro uses a four-part separation workflow:

| Stem | Intended use |
|---|---|
| **Vocals** | Lead vocal editing, layering, and phrase transformation |
| **Percussion** | Rhythm and drum-layer arrangement |
| **Bass** | Low-frequency foundation and groove |
| **Other** | Residual accompaniment and mixed instrumental content |

The separated tracks can be auditioned individually, arranged on separate lanes, and combined again in the workstation.

> **Audio separation limitation:** The separator produces broad musical categories. The `Other` stem is a residual mix; it does not reliably isolate individual instruments such as sitar, bansuri, veena, sarangi, guitar, or piano.

### Phrase-to-instrument workflow

A suitable melodic phrase can be selected, transcribed into MIDI, and rendered using a chosen SoundFont instrument. This is most reliable with a clean, monophonic, or clearly dominant melody. Dense polyphonic mixes may not yield a clean individual-instrument transcription.

### Vocal layering

Selected vocal phrases can be transformed into higher or lower octave layers and placed into separate arrangement lanes. This is digital signal processing of the recorded voice—not a newly performed singer, voice clone, or guarantee of a naturally recorded alternate vocal take.

## 🏗️ System Architecture

SwarCraft Pro is organized as a web-based studio backed by asynchronous audio-processing services.

```mermaid
flowchart TB
    U["User"] --> UI["Frontend · Studio Interface"]
    UI <-->|"HTTP / API"| API["FastAPI Backend"]
    API <--> DB[("SQLite Project Database")]
    API --> Q["Redis · Job Queue"]
    Q --> W["Celery Worker"]
    W --> DSP["Audio Processing"]
    DSP --> SEP["Stem Separation"]
    DSP --> FX["Pitch / MIDI / Instrument Rendering"]
    DSP --> FF["FFmpeg · Audio Decoding"]
    W --> FS[("Project Audio & Generated Assets")]
    UI --> WEB["Web Audio · Timeline Playback"]

    style UI fill:#312E81,stroke:#818CF8,color:#FFFFFF
    style API fill:#164E63,stroke:#67E8F9,color:#FFFFFF
    style Q fill:#7C2D12,stroke:#FDBA74,color:#FFFFFF
    style W fill:#581C87,stroke:#C084FC,color:#FFFFFF
    style DB fill:#14532D,stroke:#86EFAC,color:#FFFFFF
```

### Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Audio interaction | Tone.js, Web Audio API |
| Backend API | Python, FastAPI |
| Background processing | Celery, Redis |
| Data persistence | SQLite |
| Audio decoding & utilities | FFmpeg, ffprobe |
| Stem separation | HTDemucs |
| Pitch and audio processing | Rubber Band and supporting DSP tools |
| MIDI & instrument rendering | Basic Pitch, FluidSynth, SoundFonts |
| Deployment | Docker, Docker Compose |

## 📁 Repository Structure

```text
swarcraft-pro/
├── backend/                  # FastAPI application and audio-processing services
├── frontend/                 # Web studio and arrangement interface
├── cover-studio-patch/       # Cover Studio update assets
├── patches/                  # Incremental project patches
├── scripts/                  # Verification and maintenance scripts
├── soundfonts/               # Instrument and SoundFont catalogues
├── docker-compose.yml        # Standard multi-service deployment
├── docker-compose.gpu.yml    # GPU-oriented deployment configuration
├── .env.example              # Environment configuration template
├── Makefile                  # Project commands
├── QUICK-START.txt           # Quick-start notes
├── README-COVER-STUDIO.md    # Cover Studio update notes
├── README-REMIX-OVERHAUL.md  # Remix workstation update notes
└── VERIFICATION.md           # Verification record
```

## 🚀 Getting Started

### Prerequisites

- Docker Desktop or Docker Engine with Docker Compose.
- Git.
- A machine with sufficient CPU, memory, and disk space for audio processing.
- GPU support is optional and depends on the selected deployment configuration.

### 1. Clone the repository

```bash
git clone https://github.com/SachinUdupa578/swarcraft-pro.git
cd swarcraft-pro
```

### 2. Configure environment

Create your local environment file from the provided template and review the settings before starting the services.

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

### 3. Start the application

For the standard deployment:

```bash
docker compose up --build
```

For a GPU-oriented deployment, review `docker-compose.gpu.yml` and the host's GPU/container requirements before starting the configured services.

### 4. Open the studio

When the containers are healthy, open:

```text
http://localhost:3000
```

> First startup may take time while Docker builds images and prepares audio-processing dependencies. Check the container logs if a service does not become healthy.

## 🧪 Verification

The repository includes backend tests and project verification scripts. The checked-in verification record documents **65 passing backend tests** and **9 timeline-operation tests**, alongside configuration and source checks.

These checks cover areas such as project persistence, upload handling, API contracts, MIDI events, taal cycles, stem alignment, clip editing, fades, and timeline snapping.

A passing source-level test suite does not by itself guarantee that every audio model, browser playback path, GPU configuration, or full Docker deployment works on every machine. Run the application in its intended environment and test with your own audio files.

Useful project references:

- [`VERIFICATION.md`](VERIFICATION.md)
- [`PHASE0-VERIFICATION.md`](PHASE0-VERIFICATION.md)
- [`QUICK-START.txt`](QUICK-START.txt)

## ⚠️ Important Audio Notes

- **Stem separation is category-based.** It does not promise isolated tracks for every individual Indian instrument.
- **Phrase transcription has limits.** Clean, prominent melodic phrases generally work better than dense full mixes.
- **SoundFont timbre varies.** A Bansuri mapping may use a General MIDI flute stand-in rather than an authentic sampled bansuri recording.
- **Pitch shifting is not voice cloning.** Octave processing transforms the existing recorded voice and cannot reproduce a new singer's performance.
- **Processing requirements vary.** Separation and rendering speed depend on hardware, model configuration, and input duration.

## 🎯 Project Focus

SwarCraft Pro brings together several parts of a modern music-production workflow:

- AI-assisted audio separation.
- Timeline-based, phrase-level remix arrangement.
- Vocal pitch transformation and layered composition.
- MIDI transcription and SoundFont instrument rendering.
- Indian music references and instrument-oriented workflows.
- Independent deck playback, mixing, and export.

The goal is to give creators a more flexible way to reinterpret a song—moving from a single recording to an editable, layered musical arrangement.

---

<div align="center">

**SwarCraft Pro**  
*Reimagine the song. Rebuild the arrangement.*

</div>
