# Loopcatcher — browser sampler for Chrome (v2.1)

Sample whatever is playing in a Chrome tab (YouTube, SoundCloud, Bandcamp, Vimeo…): one click
gives you a perfectly looping, tempo-locked sample. Then split it into stems, play it on pads,
build patterns on top, add effects, and export WAV, FLAC or MIDI to your DAW.

Everything runs locally in your browser. Nothing is uploaded, and Loopcatcher only runs on
tabs you choose.

---

## Install (2 minutes)

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this folder (the one with `manifest.json`).
3. Pin Loopcatcher from the puzzle-piece menu.
4. Open a video and click the **Loopcatcher icon**. The sampler opens in the side panel and starts listening to that tab.

**Updating from 1.x:** press ↻ on the Loopcatcher card at `chrome://extensions`. Version 2 no
longer has access to every website. Click the icon on a tab to use it there, or choose
**Always allow** for sites you sample often.

## Site access (new in 2.0)

| What you do | What Loopcatcher can hear |
| --- | --- |
| Click the toolbar icon on a tab (or press `Alt+Shift+G`) | That tab, until it goes to another site |
| **Always allow** (offered once per site) | That site, in any tab, from now on |
| **Allow** on an embedded player ("Player is on vimeo.com — allow it too") | The site the player comes from |
| **Tab audio** (appears only when a player can't be read) | The whole tab's sound, while it's on |

Manage allowed sites in **Settings → Sites** (Remove, or Allow on all sites).

## Shortcuts

| Key | Action |
| --- | --- |
| `Alt+Shift+L` · `Alt+Shift+G` | Open Loopcatcher · grab from the current tab (change at `chrome://extensions/shortcuts`) |
| `Space` · `G` | Play / stop · grab |
| `Ctrl+Z` · `Ctrl+Y` (Mac: `Cmd+Z` · `Shift+Cmd+Z`) | Undo · redo |
| `1 2 3 4 / Q W E R / A S D F / Z X C V` | Pads (Pads tab, or the Kit track) |
| `←` `→` on the waveform | Move the loop a beat (`Shift`: change its length, `Alt`: quarter steps) |
| Arrows · `Enter` · `Delete` on the piano roll | Move the cursor · add or remove a note · delete (`Shift+←/→`: note length) |
| Arrows on the filter graph | Cutoff (`←/→`) and resonance (`↑/↓`) |
| `←` `→` on the tabs · `Esc` | Switch tabs · close sheets |

---

## How to use it

1. **Play the video** and click the icon. The top bar shows the source, "Listening", a live
   waveform of what's coming in, and how many seconds are ready.
2. **Grab** the moment you hear something. Pick ½, 1, 2, 4, 8 or 16 bars. Loopcatcher finds the
   tempo, key and bar lines, cuts the last full bars on the downbeat and loops them seamlessly.
   - **Random** picks a different bar-aligned loop from what you heard. **Best** lists the most repeatable loops; click one to load it.
     **No drums** grabs with the drums muted.
   - Drag the loop or its edges (Snap keeps them on the beat). Use **½ / ×2** or **TAP**, or type a BPM. Click the key to switch relative major/minor.
   - **Warp** changes tempo and pitch independently. Engines: Auto, Beats (punchy drums) and Tones (smooth, phase-vocoder style). **Formants** keeps voices natural when you transpose.
3. **Stems:** drums, bass, vocals and melody, each with mute, solo and level. Your mix survives later edits.
4. **Pads:** the loop is sliced (8, 16, or at each hit) onto 16 pads. Per pad: pitch, gain,
   attack, decay, reverse, choke group (A–C) and one-shot/gate. **Rec** records what you play
   into the Kit track. **Chop** shuffles the slices into a new loop.
5. **Sequencer:**
   - **Melody, Chords, Rhythm:** patterns in your loop's key and tempo, played by a sample from the loop or by the Pluck, Pad or 808 synths.
   - **Kit:** a drum pattern on your pads, which knows which slices are kicks, snares and hats.
   - **A–D** hold four patterns. The chain button (🔗) plays the filled slots one after another.
   - The lane under the roll switches between **Vel** and **Chance** (the probability a note plays).
   - The lock button (scale lock) keeps drawn notes in key.
   - **Feel & mix:** swing, or the **Groove** taken from your loop's own timing, plus density, length, humanize and levels.
6. **Effects:** saturation, tempo-synced delay, reverb, and a high/low-pass filter with a live
   spectrum and tempo-synced sweeps. Use the presets, save your own, or **Roll** a random chain.
7. **Export** (download icon) saves to `Downloads/Loopcatcher/`:
   - **Format:** WAV or FLAC. Turn on **ZIP** to get multi-file exports as one zip.
   - **What to export:** loop (dry, seamless with FX, or with the FX tail ringing out), loop with
     slice markers (one WAV with cue points), loop + pattern, stems, slices, pattern MIDI (notes
     and kit), pattern audio, or **Everything** (plus a sample log).

### Your work is kept
- Closing the panel is safe. Your loop (with its source audio, so you can still re-cut it), undo history, patterns, pads, one-shot and effects come back.
- Your last 8 grabs are under **Recent**.
- While the panel is open, Loopcatcher keeps listening to your 3 most recent tabs.

### What's in the exported files
- 24-bit by default (16-bit or 32-bit float in Settings), at the source rate or 44.1/48 kHz.
  16-bit files are dithered. FLAC is lossless, the same audio in about half the size.
- Loops start exactly on the downbeat and are exactly N bars long, with tempo (`acid`) and loop
  (`smpl`) metadata that Ableton, FL Studio and samplers read. FLAC files carry BPM and source tags.
- File names carry title, BPM, key and length, e.g. `My Track 124bpm F#m 2bar - Loop.flac`.
- MIDI files have tempo, time and key signatures. The Kit track maps pads 1–16 to notes 36–51 (C1–D#2).

---

## Honest notes
- **Tempo, beats and key** are measured from the audio (onsets, beat tracking that follows the
  local tempo, a kick check against off-beat basslines, chroma for the key). Half/double tempo and
  relative major/minor are the classic ambiguities. Use ½ / ×2, TAP and the key button.
- **Stems** use fast on-device spectral separation, not a neural model, so expect some bleed on dense mixes.
- **Generate** is a music-theory pattern generator, not a trained AI model.
- **Ads** on YouTube are never recorded; buffering gaps and capture dropouts are removed.

## Troubleshooting
- **Updated the folder but nothing changed, or Grab fails**: Chrome keeps running the old version
  until you press ↻ on the Loopcatcher card at `chrome://extensions` (or **Finish update** in the
  panel). Then click the icon on your tab again.
- **"Click the Loopcatcher icon to listen here"**: Chrome hides tabs from extensions until
  you click the icon there (or Always allow that site).
- **"Click once on the video page so Loopcatcher can hear it"**: Chrome blocks audio until you've interacted with the page.
- **"Hearing silence"** or **"No player on this page yet"**: press **Tab audio** to record the whole
  tab instead. DRM players (Netflix, Spotify web) stay silent either way.
- **Chrome pages** (`chrome://…`, the Web Store) can't run extensions.
- If Chrome's **"Ask where to save each file"** is on, multi-file exports ask per file. Turn on **ZIP** or switch that setting off.
- You can also drop an audio file on the panel, or use **Open audio file**.

Respect the rights of the music you sample. Clear samples before releasing them.

---

## Files
```
manifest.json               MV3 manifest: side panel, activeTab, optional per-site access, optional tabCapture
background.js               toolbar click → side panel (+ activeTab), shortcuts, registers the content script on allowed sites
content/content.js          finds the player (also inside embedded frames), captures it, skips ads, keeps the rolling buffer
content/dropouts.js         removes capture dropouts (also used for tab audio)
content/capture-worklet.js  audio-thread recorder (AudioWorklet)
panel/panel.html|css        side panel UI
panel/app.js                UI controller: site access, listen → grab → loop, edits, stems, pads, sequencer, FX, export, restore
panel/tabcap.js             whole-tab audio fallback (chrome.tabCapture)
panel/engine.js             Web Audio engine: loop, pads, sequencer (notes + kit, chain, chance, groove), FX, offline render
panel/dsp.js                tempo/key/onset analysis, seamless cutting, best-loop ranking, groove and slice roles, warp engines
panel/stems-worker.js       stem separation (worker)
panel/sequencer.js          pattern and kit generators
panel/export.js             WAV (acid/smpl/cue/INFO), FLAC, ZIP and MIDI writers
panel/idb.js                local storage for loops, sources and your session
panel/waveform.js, pianoroll.js, filtergraph.js, ui.js   canvas widgets (keyboard-accessible) and helpers
```
Store kit (privacy policy, listing, pack script): `../store/`. Tests: `../tests/`.
