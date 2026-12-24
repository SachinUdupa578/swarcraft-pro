# SwarCraft Pro — Cover Studio Repair Update

**Build:** 24 December 2026  
**Package type:** incremental patch for the existing Dual Soundboard Cover Studio project.

This is an update for your existing `swarcraft-pro` folder, not a blank replacement project. It preserves your project database, uploaded recordings, generated stems and Docker volumes.

## Install

1. Open Docker Desktop. The SwarCraft containers may remain stopped.
2. Extract this ZIP into your existing `swarcraft-pro` folder and replace files when prompted.
3. Open PowerShell in that folder and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-swarcraft-cover-studio.ps1
   ```

4. Let the installer finish. It backs up the source files and SQLite database, rebuilds the backend/worker, checks the octave renderer and Bansuri MIDI-to-WAV path, runs the frontend TypeScript check, and rolls the source files back if a check fails.

The installer detects the earlier stuck `melody_to_instrument` task, stops the old worker and clears its stale queued message before rebuilding. It does not delete your uploaded song or arrangement. After installation, run the desired Bansuri phrase conversion again.

The backend Dockerfile includes `build-essential`, which supplies GCC when Docker builds the `diffq` dependency.

## What this update changes

### 1. Vocal octave doubles and selected-section chorus

- The upper/lower controls use an explicit frequency ratio: **2.0×** for +12 semitones and **0.5×** for −12 semitones. This is a full octave, not a few semitones of same-register pitch movement.
- Rubber Band's formant-preserving mode is enabled. The R3/fine engine is preferred; the regular R2 executable is only a fallback if R3 is unavailable.
- The worker measures the source and rendered fundamental frequencies. It rejects a render that does not move approximately 12 semitones in the requested direction, rather than inserting an unverified same-register shift.
- A selected clip exposes editable **IN** and **OUT** values, plus playhead-set controls. Only that phrase range is rendered to the target vocal slot, at the corresponding position in the timeline. The original phrase is not replaced.
- A clean vocal phrase of sufficient length is needed for reliable register verification. Very breathy, noisy or mixed clips may be rejected with an explanatory error.

**Authenticity limitation:** formant preservation reduces the chipmunk/deep-resonance problem, but this remains DSP transformation of the recorded singer. It cannot create a second naturally performed singer or fully reproduce the articulation of a real singer recorded in another register. Do not interpret the verification as a guarantee of perfect naturalness on every voice.

### 2. Instrument rendering and Bansuri

- The selected destination instrument ID is passed through to the worker; changing the dropdown no longer silently uses the previous instrument.
- Basic Pitch transcription reports its note-extraction progress and uses a bounded note-only CPU pass. It skips the expensive full-song expressive bend-tracking pass.
- The note detector uses a lower activation floor with temporal cleanup so quieter melodic phrases have a better chance of producing notes. If it still cannot detect a usable melody, it fails with a readable error rather than creating an empty MIDI clip.
- The worker renders MIDI through FluidSynth, aligns the WAV to the selected phrase duration, and rejects silent output before attaching it to the target slot.
- A Cancel control is available for a queued/running audio job. The API revokes that specific Celery job and marks it cancelled so a genuinely stuck conversion does not permanently lock the import control.

**Bansuri sound limitation:** the bundled Bansuri entry is a General MIDI flute stand-in, not an authentic sampled Indian bansuri. The update verifies that the selected Bansuri mapping can produce audible WAV audio; it does not make the generic GM sample sound like a real recorded bansuri. The four-stem separator also cannot isolate Bansuri, sitar or other individual instruments by renaming a broad `Other` stem. For the best result, select a clear melody phrase rather than an entire mixed-song stem.

### 3. Independent soundboards

- Deck A and Deck B have separate Play/Pause and Stop controls, and each is scheduled against its own Web Audio player set rather than Tone.js's shared global transport.
- Starting/stopping A does not stop B. Both can play together when each deck is started explicitly.
- Muting an already-playing slot ramps only that slot's track input to silence. Unmuting a slot that was absent from the live graph rebuilds only that deck from its current playhead.
- Other project edits rebuild only the deck whose audio graph changed.

### 4. Slot editing and layout

- **Delete phrase** removes only the selected clip.
- **Clear slot** removes all clips from the selected slot without deleting the uploaded source recording.
- The blocking “STEM AUDIT PASSED” banner is hidden. Only small inline checking or warning text remains.
- Inspector, lane and toolbar text/controls receive wrapping and minimum-width constraints to prevent common overflow/overlap cases.
- The UI has animated ambient lighting, a moving gradient edge, deck glow while playing, hover/press transitions, selection glow, a live progress sheen and animated mixer entry. These are interface animations, separate from waveform rendering.
- Clip waveforms remain visible in the arrangement lanes, and a live master-spectrum display responds while either or both decks are playing.

### 5. Importing and multiple sessions

- Import is enabled again when the current audio job finishes or is cancelled. It remains disabled while a job is actively writing to the project, preventing a source replacement from racing with a worker update.
- Each board can import a different source song. Replacing a board's source clears only that board's arrangement after confirmation.
- A session selector and **＋ Session** action let you keep separate cover projects for additional songs instead of overwriting the only saved project. Switching sessions saves the current project first and stops both transports cleanly.

## What the installer checks

The install script checks backend compilation and API routes, the Celery worker tasks, Rubber Band formant/frequency options, and the existence of progress-aware transcription. It then runs an in-container smoke test that renders both octave directions and a Bansuri MIDI note through FluidSynth, checks the octave ratios, verifies WAV duration alignment, and rejects silence. Finally it runs the frontend TypeScript typecheck and confirms that the website responds.

The Bansuri smoke test validates the current General MIDI stand-in path, not authentic Indian bansuri timbre. Listening tests on your actual vocal recordings are still needed to judge the perceived naturalness of the octave doubles.
