# Loopcatcher — 10-minute manual check

The automated suite (`./run-all.sh`) covers everything that can run inside a test browser. These
few things need your own Chrome, speakers and DAW. Tick each box; if one fails, note what you saw.

**Before you start:** `chrome://extensions` → Loopcatcher card shows the latest version (click ↻ to
reload it after any update). Have a YouTube music video open.

## 1. Opening the panel and site access (2 min)
- [ ] Click the Loopcatcher icon in the toolbar → the side panel opens on the right **and starts listening** to that tab.
- [ ] A message offers **Always allow** for youtube.com → click it → Chrome asks → Allow.
- [ ] Open a second YouTube tab → the panel listens there without another click.
- [ ] Open a non-allowed site with a video (e.g. vimeo.com) → the panel says "Click the Loopcatcher icon to listen here" → click the icon → it listens.
- [ ] Close the panel, then press **Alt+Shift+L** (Option+Shift+L on Mac) → it opens again.
- [ ] The top bar shows the video's title, **Listening**, a moving waveform and a seconds counter.
- [ ] Optional: on a page where the player can't be read (the panel shows **Tab audio**), press it → Chrome asks once → the status says "Listening to the whole tab" and you still hear the page.

## 2. Hearing it (2 min)
- [ ] Let the video play ~15 s, click **Grab** → the video pauses and the loop plays through your speakers.
- [ ] Listen to the loop repeat 4–5 times: no click, gap or stumble at the loop point.
- [ ] The first hit of the loop is the kick (the "1"), not a hi-hat or the off-beat.
- [ ] Press **Space** in the panel → playback stops; press again → it plays.
- [ ] Turn on **Effects → Reverb** → you hear it immediately; turn the master knob → volume changes.

## 3. Grab from anywhere (1 min)
- [ ] Click on the YouTube page (so the panel isn't focused), play the video, press **Alt+Shift+G** → a new loop is grabbed.

## 4. Into your DAW (5 min)
- [ ] **Export (download icon) → Loop dry**, then press **Show in folder** on the message → Finder opens with the file selected.
- [ ] Set your DAW's tempo to the BPM in the file name (e.g. `124bpm`) and drag the WAV onto bar 1.
- [ ] It's exactly the number of bars in the file name, the kick lines up with the beat grid, and it loops cleanly in the DAW.
- [ ] Optional: FL Studio / Acid read the tempo automatically (the file carries tempo metadata).
- [ ] **Export → Loop with FX + tail** → the reverb/echo rings out after the loop in the DAW.
- [ ] **Sequencer → Generate**, then **Export → Pattern MIDI** → drag the .mid into the DAW: notes are in time and in the loop's key.
- [ ] **Export → FLAC**, export the loop again → the .flac opens in your DAW at the same length and tempo.
- [ ] **Pads**: play pads with 1–4 / Q–R…, they sound right; **Sequencer → Kit → Generate** plays a beat made of your slices.

## 5. Everyday use (1 min)
- [ ] Switch to another tab and back → the panel follows, and the seconds counter for the YouTube tab didn't reset.
- [ ] Close the side panel and reopen it → your last loop is restored ("Restored your last loop").

If anything doesn't behave as described, tell me which box and what happened.
