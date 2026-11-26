# Fret Compass: project memory

Fret Compass is a guitar and music-theory PWA: chord finder, modes and thaats, ragas, rhythm engine, tuner, and the **Chord Whisperer**.
It is a static site (no build step, no dependencies). The owner is a musician, not a developer: explain choices plainly and don't assume tooling knowledge.

## Layout
- `index.html`: the app (tabs, styles, original modules). Chord Whisperer markup and CSS live here too.
- `whisperer.js`: analysis engine (`window.ChordWhisperer`). Pure functions, also loadable in Node for tests.
- `whisperer-ui.js`: Chord Whisperer interface (record/upload, chart, levels, corrections, play-along, export).
- `chord-shapes.js`: guitar chord diagrams (open shapes, movable barres, fallback to `buildShape` in index.html).
- `sw.js`: service worker for offline use. **Bump `VERSION` and keep `ASSETS` current after any change**, or installed apps keep the old copy.
- `test/`: synthetic-band test harness (`synth.js`, `run.js`, `makewav.js`). `FEEDBACK.md`: tester reports.

## Decisions already made (don't relitigate)
- Module name **Chord Whisperer**. Levels: **Campfire** (major/minor), **Jazz Hands** (7ths, sus, add9, dim), **Wizardry** (extensions, alterations, slash chords).
- Analysis is **on-device only**; audio is never uploaded. No scraping chord sites (copyright/terms).
- No source separation (Demucs etc.) for now; recognition works on the full mix. A small ML chord model (e.g. Essentia.js) is the planned upgrade only if real-world accuracy is not good enough.
- Roadmap: PWA first, then Capacitor for the iOS App Store ($99/yr Apple Developer account, Mac/Xcode or cloud CI needed), Tauri/Electron for desktop.

## How the engine works (so you can tune it)
STFT -> harmonic/percussive masking -> tuning estimate -> chroma + bass note -> onset-based beat tracking (Ellis DP) ->
beat-synchronous chroma -> key (Krumhansl-Schmuckler) and meter guess -> `decode(level)` does template matching plus Viterbi.
Tuning knobs in `whisperer.js`: `CHANGE_PEN`, `DIATONIC_BONUS`, `BASS_ROOT`, `BASS_FOREIGN`, per-chord `cost` and weights in `TYPES`, `PARENT`.
Lower-level chords must stay the default winner unless the evidence beats their `cost`: that is what stops Jazz Hands/Wizardry inventing extensions.

## Testing
- `node test/run.js [song]` runs synthetic songs and prints detected chords per level. Run it after **any** change to `whisperer.js`.
- Known artifact: the `drift` song warps pitch as well as tempo, so its low score is the test's fault, not the engine's.
- Synthetic results are optimistic. Real accuracy has **not** been measured; tester feedback is the source of truth (see `FEEDBACK.md` and the `chord-feedback-triage` skill).
- Browser end-to-end checks used Playwright: upload a WAV via `#cwFile`; for the mic, stub `getUserMedia` with a stream built from the WAV (the sandbox has no audio device) and block service workers in the test context.

## Working rules
- Develop on a branch (currently `claude/chord-whisperer`). **Do not merge to `main` until the owner says so.** `main` is what GitHub Pages serves.
- Don't open pull requests unless asked.
- Commit messages end with the co-author/session lines the harness provides.

## Known weak spots
- Dense or loud-vocal mixes lower accuracy. Wizardry and Jazz Hands occasionally add a spurious 6th/maj7.
- Bar-line placement is a best guess (user can shift it). Song sections (verse/chorus) are not detected.
- The first beat of a recording is missed by the tracker; the grid is extended back to t=0 to compensate.

## Open plan
1. Friends (guitarists) test the branch and report back; log in `FEEDBACK.md`.
2. Triage patterns, tune, re-test.
3. Merge to `main` when approved, then Capacitor/iOS.
