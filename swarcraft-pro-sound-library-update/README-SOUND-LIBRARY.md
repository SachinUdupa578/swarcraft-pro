# SwarCraft Pro — Sample Library Update

This is a focused sound-library update for the already-installed instrument/percussion repair. It does not change vocal editing, stem separation, the timeline UI, project data or the database.

## What it installs

The installer downloads the pinned **GeneralUser GS 2.0.3** SoundFont (`GeneralUser-GS.sf2`, about 32 MB) and its upstream licence. The file is obtained from a mirror that explicitly hosts a local copy under the bank licence, and is pinned by SHA-256 so a changed or incomplete download is rejected. See the mirror repository and upstream licence below.

GeneralUser GS is a GM/GS sample bank with 261 instrument presets and 13 drum kits. Its relevant named presets include Sitar (program 104), Shenai (111), Pan Flute (75), Reed Organ (20), Dulcimer (15), and standard GM percussion kits. It is a more consistent base than the previous FluidR3-only mapping, but it is **not a dedicated Indian instrument library**. The author allows use in music and software projects, while noting that the provenance of some samples came from older free SoundFont sites and cannot be guaranteed with absolute certainty. Review the included licence if you plan commercial redistribution.

The instrument catalogue now:

- uses the GeneralUser Sitar and Shenai presets for Sitar and Shehnai;
- uses clearly labelled GM stand-ins for Bansuri (Pan Flute), Santoor (Dulcimer), Harmonium/Shruti Box (Reed Organ), and the instruments that do not have a dedicated preset in this bank;
- selects valid GeneralUser drum-kit bank 120 for the non-Tabla GM percussion stand-ins (the previous bank value 128 was not the GeneralUser percussion bank);
- keeps the dedicated `Tabla.sf2` installed by the previous patch.

### GeneralUser GS provenance

- Author and official information: https://www.schristiancollins.com/generaluser.php
- Local-copy mirror used by the installer: https://github.com/HKT0131/audio-assets
- Upstream licence text: https://github.com/mrbumpy409/GeneralUser-GS

## Optional Indian Ensemble bank

For more specifically Indian melodic timbres, Polyphone lists **Indian Ensemble.sf2** by E-mu Sound Central with the licence “mention the author”. Polyphone's licence page says this licence permits commercial and personal use and redistribution with attribution. The file is account-gated on Polyphone, so this patch does not copy it into the ZIP or fetch it on your behalf.

To enable it, download `Indian Ensemble.sf2` from:

- https://www.polyphone.io/en/soundfonts/instrument-sets/358-indian-ensemble
- Licence explanation: https://www.polyphone.io/en/licenses

Place the downloaded file at `soundfonts/Indian Ensemble.sf2`. Restart the backend and worker. SwarCraft will then automatically use its named presets for Tamboura/Tabla (program 0), Sarangi Riffs C (1), Sitar (2) and Sarod (4). The application continues using GeneralUser GS for instruments that are not in that bank.

## What remains a stand-in

This update does **not** magically create a real Bansuri, Mridangam, Dholak, Pakhawaj, Ghatam, Kanjira or Manjira sample library. GeneralUser GS has GM flute/organ/dulcimer/drum-kit presets, not individually sampled Indian versions of every instrument. The UI continues marking approximations as `GM stand-in` rather than claiming they are authentic.

A genuinely authentic full Indian collection needs a redistributable sample bank with clear per-instrument licensing, or original recordings for each instrument. The East-Indian SFZ library mentioned in the Zynthian community includes Bansuri, Pungi, Sarangi, Sitar, Shenai, Dholak and Khol, but this app's current renderer is FluidSynth/SF2, not an SFZ sampler. This update does not pretend SFZ is already supported.

## Install

Extract the ZIP into the existing `swarcraft-pro` project folder, then run PowerShell from the project root:

```powershell
powershell -ExecutionPolicy Bypass -File .\swarcraft-pro-sound-library-update\apply-sound-library-update.ps1 -ProjectRoot (Get-Location).Path
```

The installer backs up the four modified source/configuration files, downloads and verifies GeneralUser GS, preserves the previously-installed Tabla bank, and rolls back changed files if copying fails.

Then rebuild and restart:

```powershell
docker compose build backend worker
docker compose up -d
```

Verify:

```powershell
docker compose exec -T backend python -m compileall -q /app/swarcraft
docker compose exec -T worker python /app/scripts/verify_soundfont_library.py
docker compose exec -T frontend npm run typecheck

```

Do not use `docker compose down -v`.


## Checksum note

The pinned upstream licence file SHA-256 is `7B32EFEFDF95CE38A043799F0659853DDC00FBAA14D8C50F0ACA16B9B8B405BE` (64 hexadecimal characters). The installer contains this corrected value.
