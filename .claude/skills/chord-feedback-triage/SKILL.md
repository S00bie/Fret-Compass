---
name: chord-feedback-triage
description: Triage tester feedback about Chord Whisperer chord accuracy (wrong chords, wrong bars, tempo). Use when the user pastes reports from guitarists or says the app got a song's chords wrong. Logs the reports, finds patterns, proposes and applies tuning in whisperer.js, and re-runs the tests.
---

# Chord feedback triage

Use this when the owner passes on feedback from testers about the Chord Whisperer.

## 1. Log every report
Append each report to `FEEDBACK.md` using the template in that file. Capture: song, recording type (studio / live / self-played), input (mic / upload), level used, the app's chords vs the true chords, and notes on tempo and bar lines. If details are missing, ask the owner only for what changes the diagnosis; don't block on the rest.

## 2. Classify each mistake
Put every wrong chord into one bucket:
- **Quality confusion**: right root, wrong type (maj vs min, 7th added or missed, Em vs Cmaj7, Em7 vs G6).
- **Root error**: wrong root (often a relative major/minor, or a fifth away).
- **Timing**: right chords, wrong bar or beat (late/early change, half- or double-tempo, bar lines shifted, pickup bars).
- **Spurious complexity**: Jazz Hands/Wizardry invented an extension or slash chord.
- **Missed complexity**: the true chord was a 7th/sus/ext and the app gave a triad.
- **Key**: wrong key or wrong major/minor, which also biases chord choice.
- **Other**: fails to start, bad decode, UI confusion. These are UI/bug tasks, not tuning.

## 3. Look for patterns before changing anything
Count by bucket, level and recording type. One report is an anecdote; the same bucket across several songs is a pattern. Say plainly how many reports support each conclusion. Don't tune to a single song.

## 4. Reproduce, then tune
- Real audio from testers is usually not available. Reproduce the pattern with a **synthetic song** in `test/run.js` (progression, tempo, `vocal`, `noise`, `clip`, `drums` options in `test/synth.js`) that mimics the conditions: e.g. loud vocals, distortion, no drums, fast changes.
- Tune the smallest knob that explains the bucket (see "Tuning knobs" in `CLAUDE.md`): `cost` / weights in `TYPES` for spurious or missed complexity, `CHANGE_PEN` for flicker or sluggish changes, `BASS_ROOT` / `BASS_FOREIGN` for quality confusion, key bonus for key problems, tracker settings for timing.
- Never raise a level-3 chord's chance without checking it doesn't create false positives at levels 2 and 3 on the plain songs.

## 5. Verify and report
- Run `node test/run.js` before and after. Report the before/after table for Campfire, Jazz Hands and Wizardry. A tweak that helps one song but regresses another is not done.
- If `whisperer.js` changed, bump `VERSION` in `sw.js`.
- Commit on the current branch with a message that names the pattern fixed. Do not merge to `main` or open a PR unless the owner asks.
- Summarise for the owner in plain language: what testers found, what you changed, what you could not fix and why (and whether a trained model is the next step).

## Escalate to the model upgrade when
Mistakes are mostly in **dense mixes or at Jazz Hands/Wizardry** across several songs, and tuning only moves errors around. Say so and propose adding a small ML chord model (e.g. Essentia.js), with the trade-offs (download size, offline caching, licence).
