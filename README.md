<p align="center">
  <img src="docs/assets/icon.png" width="72" height="72" alt="Loopcatcher icon">
</p>

<h1 align="center">Loopcatcher</h1>

<p align="center">
  <b>Sample anything playing in Chrome.</b><br>
  One click turns the last bars of a video into a seamless, tempo-locked loop —<br>
  then split it into stems, play it on pads, build patterns on top and export to your DAW.
</p>

<p align="center">
  <a href="https://github.com/Abhiroop1122/loopcatcher/releases/latest"><b>Download</b></a> ·
  <a href="https://abhiroop1122.github.io/loopcatcher/">Website</a> ·
  <a href="#install">Install guide</a> ·
  <a href="#troubleshooting">Help</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-116%2B-1c1c1c?logo=googlechrome&logoColor=f2a541" alt="Chrome 116+">
  <img src="https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-1c1c1c" alt="Windows, macOS, Linux">
  <img src="https://img.shields.io/badge/license-MIT-1c1c1c" alt="MIT license">
  <img src="https://img.shields.io/badge/uploads-none-1c1c1c" alt="Nothing is uploaded">
</p>

<p align="center">
  <img src="docs/assets/fulltab-loop.png" alt="Loopcatcher in a full tab: the grabbed loop on the left, tools on the right" width="900">
</p>

---

## What it does

| | |
| --- | --- |
| **Grab** | Press **Grab** while a video plays. Loopcatcher finds the tempo, key and bar lines, cuts the last ½–16 bars on the downbeat and loops them seamlessly. |
| **Stems** | Drums, bass, vocals and melody, separated on your computer. Mute, solo and mix them. |
| **Pads** | The loop sliced onto 16 pads (pitch, decay, reverse, choke groups, one-shot or gate). Record what you play, or **Chop** the slices into a new loop. |
| **Sequencer** | Melody, chord, rhythm and drum-kit patterns in the loop's key and tempo. Four slots you can chain, per-note chance, swing or your loop's own groove. |
| **Effects** | Saturation, tempo-synced delay, reverb and a filter with a live spectrum and tempo-synced sweeps. |
| **Export** | WAV or FLAC (16/24-bit or 32-bit float): the loop, stems, slices, pattern MIDI and audio, or everything as one ZIP. Files carry BPM and key in the name and loop/tempo metadata your DAW reads. |

It runs in Chrome's side panel next to the video, or in its own full tab (**Settings → Open in a full tab**).
Everything happens locally in your browser: no account, no uploads, no tracking.

<p align="center">
  <img src="docs/assets/panel-loop.png" width="200" alt="Loop">
  <img src="docs/assets/panel-stems.png" width="200" alt="Stems">
  <img src="docs/assets/panel-pads.png" width="200" alt="Pads">
  <img src="docs/assets/panel-seq.png" width="200" alt="Sequencer">
</p>

---

## Install

Works in **Google Chrome 116 or newer** on **Windows, macOS, Linux and ChromeOS**.
Loopcatcher isn't on the Chrome Web Store yet, so you load it yourself — it takes about two minutes.

### 1. Download

Go to **[Releases](https://github.com/Abhiroop1122/loopcatcher/releases/latest)** and download `loopcatcher-2.1.0.zip`
(under *Assets*).

### 2. Unzip it somewhere permanent

Chrome runs the extension from this folder, so don't leave it in a temporary place and don't delete it later.

| Windows | macOS | Linux |
| --- | --- | --- |
| Right-click the zip → **Extract All…** → choose e.g. `Documents\Loopcatcher` → **Extract** | Double-click the zip, then move the folder to e.g. `Documents` | `unzip loopcatcher-2.1.0.zip -d ~/Loopcatcher` |

The folder you end up with must contain a file called `manifest.json`.

### 3. Load it into Chrome

1. Open a new tab and go to **`chrome://extensions`**
2. Switch on **Developer mode** (top-right corner)
3. Click **Load unpacked** and select the unzipped folder (the one with `manifest.json`)
4. Click the puzzle-piece icon in the toolbar and **pin** Loopcatcher

> **Windows:** at start-up Chrome may ask you to *disable developer mode extensions*. Choose to keep it — Chrome shows this for every extension you load yourself.

### 4. Your first loop

1. Play a song or video (YouTube, SoundCloud, Bandcamp, Vimeo…)
2. Click the **Loopcatcher icon** on that tab — the side panel opens and starts listening
3. Let it play for a few seconds, then press **Grab**
4. Your loop plays. Drag its edges, try **½ / ×2** on the tempo, open **Stems**, **Pads** or **Sequencer**
5. Press the **download icon** to export

The first time, Loopcatcher offers **Always allow** for the site so you don't need to click the icon there again.

### Updating

Download the new zip, replace the contents of your Loopcatcher folder, then press **↻** on the Loopcatcher card at
`chrome://extensions` (or **Finish update** in the panel). Your loops, patterns and settings are kept.

---

## Shortcuts

| Keys | Does |
| --- | --- |
| `Alt` `Shift` `L` | Open Loopcatcher (on a Mac, `Alt` is `Option`) |
| `Alt` `Shift` `G` | Grab from the current tab |
| `Space` · `G` | Play / stop everything · Grab |
| `Ctrl` `Z` / `Ctrl` `Y` (Mac: `⌘` `Z` / `⌘` `Shift` `Z`) | Undo / redo |
| `1 2 3 4` `Q W E R` `A S D F` `Z X C V` | The 16 pads (the same keys by position on AZERTY / QWERTZ keyboards) |
| `←` `→` on the waveform | Move the loop by a beat (`Shift`: change its length, `Alt`: quarter steps) |
| `Esc` | Close sheets and menus |

Change the global shortcuts at `chrome://extensions/shortcuts`.

---

## Privacy

- Audio is captured, analysed and exported **inside your browser**. Nothing is sent anywhere.
- Loopcatcher only hears a tab after **you click its icon there**, or on sites you chose **Always allow** for (manage them in Settings → Sites).
- **Tab audio** (recording the whole tab's sound) is optional and asks Chrome's permission the first time.
- Full policy: [store/PRIVACY.md](store/PRIVACY.md).

Please respect the rights of the music you sample and clear samples before releasing them.

---

## Troubleshooting

| You see | Do this |
| --- | --- |
| *Click the Loopcatcher icon to listen here* | Chrome hides tabs from extensions until you click the icon on that tab (or choose Always allow). |
| *Click once on the video page so Loopcatcher can hear it* | Chrome blocks audio until you've interacted with the page. Click anywhere on it. |
| *Hearing silence* / *No player on this page yet* | Press **Tab audio** to record the whole tab instead. DRM players (Netflix, Spotify web) stay silent either way. |
| Grab does nothing after you updated the folder | Chrome keeps running the old version until you press **↻** at `chrome://extensions` (or **Finish update**). |
| Every exported file asks where to save | Turn on **ZIP** in the export menu, or switch off Chrome's *Ask where to save each file*. |
| Sound in two places | Only one Loopcatcher window plays at a time, and **Space** / ■ stops everything. If a video keeps playing, that's the page itself — pause it there. |
| `chrome://` pages, the Web Store | Chrome doesn't allow extensions there. |

More detail: [the in-app guide](sampler%20chrome%20extension/README.md).

---

## For developers

```
sampler chrome extension/   the extension (Manifest V3, no build step, no dependencies)
  background.js             toolbar click → side panel, shortcuts, per-site script registration
  content/                  page script: finds the player, captures it, skips ads, rolling buffer
  panel/                    the UI and the audio engine (Web Audio), DSP, stems worker, exporters
tests/                      browser and DSP test suites (Node + a throwaway Chrome profile)
store/                      privacy policy, store listing, screenshots, pack script
docs/                       the website (GitHub Pages)
```

**Run the tests** (Node 20+, Google Chrome installed; macOS/Linux shell, or Git Bash/WSL on Windows):

```bash
cd tests && ./run-all.sh            # ≈ 15 min; add --youtube for a live YouTube check
```

The suites never touch your own Chrome profile. They cover tempo/key accuracy on 30 generated songs, seamless
cutting, every export format (checked with ffmpeg when available), site access and permissions, embedded players,
tab audio, updating an older copy, and playback (one Stop silences everything, one window plays at a time).

**Build the zip:** `store/pack.sh` → `store/dist/loopcatcher-<version>.zip`.

---

## License

[MIT](LICENSE). Loopcatcher is an independent project and is not affiliated with any website it can sample from.
