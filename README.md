# Fret Compass (PWA)

Static site: host this folder over HTTPS (GitHub Pages / Netlify / Cloudflare Pages).
Local test: `python3 -m http.server 8080` then open http://localhost:8080 (localhost counts as secure).

Install: Chrome/Edge → install icon in address bar. iPhone → Safari → Share → Add to Home Screen.
After editing any file, bump `VERSION` in `sw.js`.
`icons/icon-1024.png` is the App Store icon for the later Capacitor step.

## Chord Whisperer

A tab that listens to a song (live microphone or an uploaded audio file) and writes a chord chart at three levels:
**Campfire** (major/minor), **Jazz Hands** (7ths, sus, add9) and **Wizardry** (extensions, alterations, slash chords).

Everything runs on-device. Files: `whisperer.js` (analysis engine), `whisperer-ui.js` (interface), `chord-shapes.js` (diagrams).

How it works: STFT, harmonic/percussive masking, tuning estimate, chromagram plus bass note, onset-based beat tracking,
beat-synchronous template matching with Viterbi smoothing, key from Krumhansl-Schmuckler profiles.

Tests use a synthetic band (strummed guitar, bass, drums, a vocal-like melody) so they need no audio files:

```bash
node test/run.js          # all synthetic songs, prints detected chords per level
node test/run.js jazz     # one song
```

Accuracy on real recordings has not been measured yet. Expect good results on clear guitar or piano, weaker on dense mixes.
