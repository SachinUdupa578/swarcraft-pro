# SoundFont directory

Place user-supplied General MIDI or Indian-instrument SoundFonts here (`.sf2` or `.sf3`).
This directory is mounted read-only into the backend and worker containers.

The Phase 0 container image installs Debian's `fluid-soundfont-gm` package and checks
`/usr/share/sounds/sf2/FluidR3_GM.sf2` as the clearly labelled General MIDI stand-in.
No instrument mapping is inferred from a user-supplied bank. Bank/program metadata and
licence details will be recorded in the instrument catalogue in the later instrument phase.
