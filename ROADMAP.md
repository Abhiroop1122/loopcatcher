# Loopcatcher — roadmap (v2.1, 4 Dec 2026)

## v2.1 — playback, Windows, full-tab layout, lighter

**Sound playing in several places / Stop not stopping everything — fixed:**
- One **Stop** (Space, the main ■ or the pattern's ■) silences everything: loop, pattern, pads and one-shot previews, measured at the panel's real output.
- Only **one Loopcatcher window plays at a time**: sound in the side panel stops the full tab and the other way round (a short note says why).
- Restarting playback (½ / ×2, stems, undo, re-cut) no longer leaves the old run's notes playing on top of the new one.
- Changing a pattern setting after Stop no longer starts playback again, and a muted pattern stays muted.
- One-shot previews replace each other instead of stacking. The pattern gets its own **Mute**.
- **Open in a full tab** moves the session (the side panel closes, and the latest edits come along) instead of copying it.
- With **Tab audio** on, the tab's own sound is muted while Loopcatcher plays (it no longer plays twice).
- The toolbar icon and Alt+Shift+G only reach the Loopcatcher window in that browser window.

**Windows (and other keyboards):** Ctrl+Y redo and Ctrl labels in the help; pad keys by key position (AZERTY/QWERTZ);
the sample-log CSV opens correctly in Excel; folder names like `CON`/`NUL` are made safe; accented titles keep their
accents in file names; 96/192 kHz audio interfaces run at 48 kHz (same sound, a quarter of the memory).

**Full-tab layout:** from 980 px wide the waveform and transport stay on the left while the tools sit on the right;
larger waveform and piano roll; no sideways scrolling at any width.

**Lighter:** nothing is redrawn while idle (0 layouts per second), the filter graph only redraws when it changes, and
the audio thread sleeps after 12 s of silence (wakes on the next sound). Idle panel ≈ 25 ms of work per second.

**Robustness:** the page script no longer waits forever on Chrome's audio unlock; site registration calls are queued.

**Verified for v2.1** (`tests/run-all.sh`, Chrome 158, throwaway profiles, 4 Dec 2026): **all suites passed, 0 console errors.**
Audio analysis, warp, FLAC/ZIP and stress suites passed; benchmark unchanged (tempo 26/30 exact, 29/30 allowing ½/×2; key 29/30;
loop starts on a beat 30/30). Browser: main 44/44, extra 34/34, FX 8/8, site access / embeds / tab audio / keyboard 42/42,
updating an unpacked copy 19/19, playback 21/21 (one Stop silences everything, one window at a time, restart without doubled
notes, idle sleep and wake, icon/shortcut reach only their own window, move to a full tab).


## 0. Status after Phases A–D (v2.0)

| Item | Status |
| --- | --- |
| A1 tests kept with the project | Done (`tests/`, one command: `./run-all.sh`) |
| A2 your manual check | Checklist ready: `tests/MANUAL-CHECK.md` (updated for 2.0) — needs you |
| A3 confidence indicators, key from the whole track | Done |
| A4 accuracy benchmark | Tool + 30 synthetic songs done. **Real-music set needs your decision** on a track source |
| B5 neural stems | **Not built — needs your decision** (on-device model ≈ 80 MB + 15 MB runtime, where to host it) |
| B6 kick-locked loop starts | Not shipped (no change to the hit finder) |
| B7 better time-stretch / pitch | Done: Warp engines Auto / Beats / Tones + formant keeping |
| B8 keep source audio + undo across reopen | Done |
| B9 smaller transfers | Done: 16-bit chunked grabs; plus a capture-dropout filter |
| C10 drag a loop into the DAW | Skipped (your call) |
| C11 sequencer | Done: notes + Kit track, slots A–D with chain, chance lane, scale lock (MIDI drag-out skipped) |
| C12 pads | Done: pitch, gain, attack, decay, reverse, choke groups, one-shot/gate, keyboard, Rec into Kit |
| C13 best loop | Done (Best) |
| C14 groove extraction | Done (Groove slider) |
| C15 export formats | Done: FLAC 16/24-bit, ZIP, WAV with slice cue markers, Kit MIDI (MP3 not done) |
| UI | Redesigned: neutral greys + one accent, icon header, tabs, animated waveforms, live input strip |
| D16 Web Store build | Done: no site access at install; one click on the icon = that tab (activeTab); “Always allow” per site; privacy policy, listing, permission reasons, screenshots, `store/pack.sh` |
| D17 embedded players + tab audio | Done: all frames, follows the player into iframes, asks for the embed's site; whole-tab `tabCapture` fallback |
| D18 Edge / Brave / Firefox | **Not verified**: only Chrome is installed here. `store/pack.sh --firefox` builds an untested Firefox package |
| D19 accessibility | Done: keyboard control of tabs, waveform, piano roll, filter graph; dialog focus; every control named |

### Verified for v2.0
One command (`tests/run-all.sh --youtube`), real Chrome 158 with throwaway profiles, 4 Dec 2026: **all suites passed, 0 console errors**.

| Suite | Result |
| --- | --- |
| Audio analysis (Node) | 36/36 |
| Warp engines | all passed: kicks stay on the new grid (≤ 0.1 ms), no pre-echo on drums, formants kept within ~100 Hz |
| FLAC / ZIP / markers / groove / best / chain (Node) | 29/29, FLAC bit-exact against ffmpeg at 44.1/48/96 kHz, 16/24-bit |
| Loop-length stress | ~3,800 steady loops + 43 on real YouTube audio: 0 wrongly stretched; drift median 0.3 ms |
| Accuracy benchmark (30 songs) | tempo 26/30 exact, 29/30 allowing ½/×2; key 29/30 (the wrong one flagged "unsure"); loop starts on a beat 30/30 |
| Browser — main | 44/44 |
| Browser — extra | 34/34 |
| Browser — FX tails | 8/8 |
| Browser — Phase C + D | 41/41: fresh install has no site access; a real toolbar click opens the panel and listens; embedded player in a cross-site frame found and grabbed (124 BPM, F# minor); whole-tab audio through `tabCapture` grabbed the same tempo and key; pads, Kit, chain, chance, groove, Best; FLAC (ffmpeg-checked), cue-marker WAV, ZIP, Kit MIDI; keyboard and screen-reader checks |
| Exported files | every WAV/MIDI/CSV valid (`checkfiles.py`) |
| Live YouTube | 7/7 (123 BPM on a 124 BPM video, seamless wrap, stems) |

### Found and fixed during Phase D verification
1. **Opening the panel from the toolbar did not grant `activeTab`** (Chrome's `openPanelOnActionClick` gives the panel no access), so with per-site permissions a fresh install couldn't even read the tab's address to ask for it. The icon click is now handled by Loopcatcher, which opens the panel itself; that click grants access to the tab.
2. Restore test expected a loop that couldn't be re-cut; since B8 the restored loop keeps its source audio (test updated to check the stronger behaviour).
3. Chrome's offline renderer can differ by 1–2 LSB (24-bit) between two renders of the same pattern; the chance pattern itself is identical every time (test now compares samples, ≤ 2 LSB).
4. **Grab failed after updating the folder without reloading** ("The tab sent incomplete audio"). Chrome keeps running the old manifest, background and page script until the extension is reloaded, but the side panel loads the new files, so the 2.0 panel was talking to the 1.0 page script. The page script now uses a versioned port name and a liveness flag, so the panel only talks to a live copy of the current script and runs its own otherwise. The panel also detects the mismatch and shows **Finish update** (reloads the extension). Covered by `tests/e2e-update.mjs`.

### Still needs a person
- Chrome's permission prompts (Always allow, Allow for an embed, first Tab audio) can't be answered by an automated test; everything after the grant is tested.
- Speakers, DAW import, and other browsers: `tests/MANUAL-CHECK.md`.

---

# v1.2 evaluation (kept for reference)

## 1. Where it stands (verified)

Everything below was checked in a real Chrome 158 (separate test profile), plus Node unit tests.

| Area | Result |
| --- | --- |
| Static checks | Manifest + all referenced files OK, no inline scripts (Chrome security policy), 174 unique element IDs / 156 references resolve, all imports valid, every file parses |
| Audio analysis (unit) | 33/33 checks: tempo, key, beat phase, downbeat, seamless seam, DAW alignment, warp, onsets, pitch, stems, pattern generator, WAV/MIDI writers |
| Loop-length stress test | ~3,800 steady loops (½–8 bars, 12 capture offsets, two songs, two sample rates) + 58 positions on real YouTube audio: **0** wrongly stretched |
| Drifting recordings (±3–4%) | Typical loop-length error **~1 ms** (plain grid: ~45 ms); worst case ~29 ms (grid: ~220 ms) |
| Browser — main suite | 44/44: listening, ad skipping, grab, edits, undo/redo, tap, slices, stems, sequencer + mouse editing, FX, export, power, tab switching, restore after reopening, file open, help |
| Browser — extra suite | 30/30: side-panel + shortcut registration, every loop length, Random, Melody, warp pitch, keyboard shortcuts, pads, one-shot from stems, all 12 mode × sound combos, every FX control, presets, every export type, 16-bit/48 kHz settings, "new track" banner, second song (100 BPM D major), Clear/Undo, recents, pop-out |
| Browser — FX tail suite | 8/8: seamless FX loop matches a fully settled render (-48 dB error), "+ tail" rings out to silence in whole bars |
| Live YouTube | Capture, real ad skipped, grab (123/124 BPM correct), seamless wrap, auto-pause, stems, 0 exceptions |
| Console errors across all runs | 0 |

### Bugs found and fixed during this verification
1. **Beat grid on the off-beats for songs with an off-beat bassline** (very common in house). The 100 BPM test song was a half-beat (300 ms) off, so loops would have started on the off-beat. Fixed with a sub-bass "kick punch" check → now within ~0.5 ms.
2. **Drift correction stretched steady loops** (up to 34 ms; 6–8 of 58 real-YouTube positions). Fixed with a statistical test over every beat in the loop → 0 false stretches.
3. **Constant-tempo grid wandered up to ±245 ms on drifting recordings.** Replaced with beat tracking that follows the local tempo → median ~0.3 ms.
4. Earlier in this round: a crash when stem waveforms redrew after stems were cleared; grabbing hung while the panel was hidden; sequencer sliders overflowed the narrow panel.

## 2. Honest weak spots

| # | Weak spot | Impact |
| --- | --- | --- |
| W1 | **Stems are signal-processing, not a neural model.** Ground-truth match on the test song: vocals 0.97, melody 0.77, bass 0.79, drums 0.71. | Audible bleed on dense real mixes; not as clean as the reel's "AI stems". |
| W2 | **Key detection on short captures.** Live test: 5 s of a D minor track → "A minor" (63% confidence). Relative major/minor and the dominant key are common confusions. | Sequencer patterns may be in a related key until the user clicks KEY. |
| W3 | **Real-music accuracy isn't benchmarked against ground truth.** Synthetic songs have exact answers; real tracks were only checked against video titles (one title was itself wrong). | Unknown error rate on real libraries (rap, jazz, live bands, no-kick ambient). |
| W4 | **Hit timing on real mixes scatters ±10–20 ms between beats** (layered kicks, claps, hats). The loop start is placed on the detected hit, so on some real tracks it may sit a few ms off the kick. | Usually inaudible; could matter for tight DAW layering. |
| W5 | Drift worst cases still ~25–29 ms. | Rare; only on genuinely drifting recordings. |
| W6 | Not automatable here: clicking the toolbar icon to open the side panel, the Alt+Shift shortcuts at browser level, real speaker output, dragging files into Ableton/FL/Logic. Only tested on macOS. | Needs a short manual check on your machine. |
| W7 | Restored loops (after closing the panel) can't be re-cut, because the source audio isn't saved; undo history isn't saved either. | Minor workflow limits. |
| W8 | Each grab sends up to 45 s of uncompressed audio from the tab to the panel (~16–21 MB). | Fine on a laptop; wasteful. |
| W9 | No capture inside embedded players (iframes) or on DRM sites (Netflix, Spotify web). | DRM is impossible by design; iframes are doable. |
| W10 | Broad permission ("read and change all your data on all websites"). | Will matter for a Web Store listing. |
| W11 | The test suite lives in a temporary folder, not in the project. | Could be lost; future changes need it for regression testing. |

## 3. Plan of action

### Phase A — next steps (small, high value)
1. **Keep the test suite with the project** (`tests/` next to the extension) so every future change is re-verified (W11).
2. **Your manual check** (10 minutes): toolbar icon opens the panel; Alt+Shift+L / Alt+Shift+G; sound plays through your speakers; drag an exported loop into your DAW and confirm it lines up with bar 1 and picks up the BPM (W6).
3. **Confidence indicators**: show "Am?" when the key or tempo is uncertain, and analyse the whole captured buffer for the key (not just the latest segment) (W2).
4. **Real-music benchmark**: 25–30 royalty-free tracks across genres with hand-checked BPM, key and downbeat; measure and tune against them (W3, W4).

### Phase B — quality upgrades
5. **Neural stems (optional download)**: an on-device model (e.g. a Demucs/Open-Unmix–class network via WebGPU/ONNX, downloaded on first use), keeping today's fast separation as the fallback (W1).
6. **Kick-locked loop starts** using the benchmark from step 4: multi-band onset detection that prefers the kick's attack (W4).
7. **Better time-stretch/pitch** (phase-vocoder class, formant-aware pitch shifting) to replace WSOLA in Warp.
8. **Save the source audio for restored loops** (with a size cap) and persist undo history (W7).
9. **Smaller transfers**: send only the audio a grab needs, as 16-bit or in chunks (W8).

### Phase C — features from the reel and beyond
10. **Drag a loop straight from the panel into your DAW** (needs testing per DAW).
11. **Sequencer**: several tracks (a drum kit from your slices), per-step probability, pattern chaining, scale lock, MIDI drag-out.
12. **Pads**: per-pad pitch, gain, reverse and envelope; choke groups; record pad playing into the sequencer.
13. **"Find the best loop"**: scan the whole buffer and suggest the most loopable 2/4/8 bars.
14. **Groove extraction**: take the swing/timing feel from the sample and apply it to generated patterns.
15. **More export formats**: ZIP bundle, FLAC/MP3, one WAV with slice markers.

### Phase D — release
16. **Chrome Web Store build**: narrower permissions (ask per site when needed), privacy policy, listing, screenshots (W10).
17. **Embedded players** (all frames) and a tab-capture fallback where element capture fails (W9).
18. **Edge / Brave check**, then a Firefox port.
19. **Accessibility**: keyboard control of waveform/roll/graph, screen-reader labels.

### Phase E — optional cloud "AI" (needs your decisions on cost & privacy)
20. Natural-language effects ("make it dusty and dubby" → FX settings), sample descriptions and tags, and pattern ideas conditioned on the loop — via a cloud model with your own API key, off by default.

**Recommended order:** A1 → A2 → A3 → A4, then B5 (biggest audible jump) and B6, then C.
