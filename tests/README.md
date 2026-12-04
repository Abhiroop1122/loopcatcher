# Loopcatcher tests

Run everything from this folder:

```bash
./run-all.sh
```

Add `--youtube` to also check capture on a real YouTube video (needs internet; it also records
a short capture that the stress test then uses).

What runs:

| Script | What it checks |
| --- | --- |
| `dsptest.mjs` | Audio analysis in Node: tempo, key, beat phase, downbeat, seamless + DAW-aligned loop cutting, drift, warp, onsets, pitch, stems vs ground truth, pattern generator, WAV/MIDI writers |
| `bench.mjs` | Accuracy on 30 varied songs (house, techno, boom-bap, trap, drum & bass, no drums, lo-fi, drifting tempo, pop progressions): tempo, key, "unsure" flags, loop start on beat/bar, loop length. Also scores real recordings: `node bench.mjs "../sampler chrome extension" --dir <folder>` with a `truth.csv` (`file,bpm,key`) |
| `calibrate.mjs` | Prints the confidence numbers behind the "unsure" marks on known cases |
| `stress.mjs` | Thousands of loops at every length and capture offset: steady music must never be stretched; drifting recordings must follow the real bar length |
| `e2e.mjs` | The extension in a real Chrome: listening, ad skipping, grab, edits, undo/redo, tap, slices, stems, sequencer (with real mouse drags), FX, export, power, tab switching, restore after reopening, file open |
| `e2e-extra.mjs` | Side-panel/shortcut registration, every loop length, Random, Melody, warp pitch, keyboard shortcuts, pads, every sequencer combo, every FX control, presets, every export type and setting, "new track" banner, a second song in a major key |
| `e2e-fx.mjs` | Seamless FX loops and the "+ tail" export with long reverb/echo |
| `e2e-cd.mjs` | Phase C + D in three Chrome profiles (no access / page allowed / page + embed allowed): store manifest, “click the icon” flow through a real toolbar click (activeTab), Always allow, embedded-player frames and their Allow, whole-tab audio through `tabCapture`, pads (pitch, choke, reverse, gate, keys, Rec), Kit track, slots + chain, chance, groove, Best, FLAC (checked with ffmpeg), slice-marker WAV, ZIP, Kit MIDI, keyboard control of tabs/waveform/roll/filter, dialog focus, accessible names |
| `e2e-update.mjs` | Updating an unpacked copy: 1.0.0 (`fixtures/v1.0.0`) loaded, folder replaced by the current version without reloading → Grab still works and the panel offers **Finish update**; after the reload (page not reloaded, old script orphaned) and after a second reload, Grab works and exactly one live page script answers |
| `e2e-playback.mjs` | Playback, measured at the panel's real output: the main Stop silences loop + pattern + pads + previews; the pattern's ■ stops everything and Mute leaves the loop; previews don't stack; with two panels (side panel + full tab) sound in one stops the other; “Open in a full tab” moves the session (with unsaved edits) and closes the side panel |
| `warptest.mjs` | Time-stretch/pitch engines (Beats, Tones, formants) against the old one |
| `phasec.mjs` | FLAC encoder bit-exact against ffmpeg, ZIP, WAV cue markers, groove extraction, best-loop ranking, pattern chain |
| `e2e-yt.mjs` | Live YouTube capture (optional) |
| `checkfiles.py` | Every exported WAV/MIDI/CSV is valid (lengths, tempo + loop metadata) |

Helpers: `cdp.mjs` (drives Chrome over the DevTools protocol), `gentrack.mjs` + `gensong.mjs` +
`mksite.mjs` (synthetic test songs with known tempo, key, beats and stems), `icons.mjs` (regenerates the icons).

See `MANUAL-CHECK.md` for the 10-minute check that needs your own Chrome, speakers and DAW.

Notes:
- Chrome runs headless with a throwaway profile in `work/`; delete `work/` any time.
- Loopcatcher asks for site access at run time and a test can't answer Chrome's prompt, so each browser suite loads a copy of the extension that already lists the test site as allowed (`prepExt` in `cdp.mjs`). `e2e-cd.mjs` also runs a copy with no access at all.
- Needs `ffmpeg`/`ffprobe` for the FLAC checks.
- Requires Node 22+ and Python 3. Set `CHROME_PATH` if Chrome isn't in `/Applications`.
