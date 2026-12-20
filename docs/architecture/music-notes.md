# Music notes engine

The notes that rise from the music player's icon (`LimaMusicNotes.sys.mjs`) follow the song you hear. Everything happens on the Mac, in memory: no sound is recorded, stored or sent, and listening runs only while the notes can be seen and something plays (see `AudioPulse.swift` for the tap, its lease and macOS's System Audio Recording access).

## What the relay hears (native)

`AudioPulse` taps the Mac's output mix and turns each 25 ms into one `media.pulse` reading (`protocols/ipc/bridge-v1.md`):

| Field | From | Used for |
|---|---|---|
| `rms`, `low`, `high` | one-pole filters (`PulseAnalyzer`) | kicks, loudness, the song's parts |
| `flux` | spectral flux over a 2,048-sample Hann-windowed FFT (vDSP), half-wave rectified log magnitude | onsets the loudness misses: strums, piano notes, sung syllables |
| `bands` | RMS of six bands of the same spectrum | song sections (the sound's colour) |
| `centroid` | the spectrum's centre of mass | brightness (sent for future use) |
| `pitch`, `clarity` | harmonic product spectrum, 80–1,100 Hz, parabolic interpolation, as a MIDI note | how high the notes fly |
| `sound` | Apple's on-device classifier (`SNClassifySoundRequest` version 1), 3 s windows overlapping by half | talking vs singing vs music vs an instrument |
| `latency` | the output device's latency, safety offset, buffer and stream latency (Core Audio) | landing notes when you hear the beat (AirPods are ~0.2 s late) |

(`MusicAnalysis.swift`.) The classifier gets its samples on its own queue and keeps none.

## What the browser does with it (`ui/music-pulse.sys.mjs`, pure and tested in Node)

- **Beats.** `LiveBeat`: the kick (bass jump) first; without a kick lately, onsets from the whole sound's loudness or from spectral flux (`FluxOnsets`: above the last second's median flux by a margin, and rising).
- **Predictive beat clock.** `BeatClock` is a small phase-locked loop: the tempo heard sets its period, each beat nudges its phase (35%) and period (5%, at most 1%), a hit a third of a beat off the grid is syncopation and is ignored, and `confidence` rises while beats land within 45 ms. Once locked it also times the soft "fill" notes for kicks the mix hides.
- **Output latency.** `noteTime`: a beat's note appears at the beat (the reading's time less the analysis window's 20 ms, snapped to the clock when it's locked and within 70 ms) plus the output latency, never in the past.
- **Parts.** Quiet, groove, build, drop and break, from loudness against the song itself (unchanged).
- **Sections.** `SongSections`: each second's band energies and loudness are a signature; when the last 4 s differ from the rest of the section (and the section is at least 8 s old), a new one began where the colour jumped. Once 4 s of it are heard it is named: an earlier section's letter if it sounds like it (a chorus coming back), else the next letter. A new section sends a small burst of notes (bigger for one coming back), and each letter has its own glyph mix (`glyphsFor`). The player shows it as `data-section`.
- **Melody.** `MelodyHeight`: clear pitches over the last 20 s set the range (5th to 95th percentile), and the melody's place in it, median of three, scales a note's rise from 65% to 135% (`melodyRise`).
- **Talking.** `SoundKind` steadies the classifier over its last three answers; two "talking" answers in a row rest the notes (a podcast, a call). The player shows `data-sound` and, for an instrument, `data-instrument`.

Without the spectrum (an older relay, or the first 43 ms), the readings are the three loudness numbers and everything works as before.

## Tests

- Native: `MusicAnalysisTests` (pitch of A4 and C4, bands and brightness, flux on a new note, the classifier's labels, Apple's classifier on a chord), `AudioPulseTests`.
- Node: `browser/tests/music-engine.test.mjs` (flux onsets, the clock locking and ignoring syncopation, latency, melody height, sections A–B–A–B, talking, strums without a kick), `music-live.test.mjs`, `music-pulse.test.mjs`.
- Packaged: `music_notes.py`, `music_listen.py`, `spotify_notes.py`.

Real-song tuning (thresholds for sections and flux on a wide set of music, and AirPods' latency as reported vs heard) needs a real Mac with System Audio Recording allowed.
