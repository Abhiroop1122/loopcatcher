# Chrome Web Store listing — Loopcatcher

## Name
Loopcatcher — Browser Sampler

## Summary (≤ 132 characters)
Grab perfect loops from any video in Chrome. Stems, pads, a pattern sequencer, effects and WAV/FLAC/MIDI export for your DAW.

## Category
Tools (alternative: Entertainment → Music)

## Single purpose (Privacy practices tab)
Loopcatcher records the last few seconds of audio from a tab the user chooses, so the user can cut it into a loop or samples, play it back and export it.

## Description
Hear something you want to sample? Press Grab.

Loopcatcher listens to the video or music player in the current tab and keeps the last few seconds in memory. One press turns what just played into a loop that repeats seamlessly, already in time and in key.

• Grab — the last ½ to 16 bars, cut on the beat, with tempo and key detected
• Best — finds the most repeatable bars in what you heard
• Warp — change tempo or pitch, with engines for beats or tones and formant keeping
• Stems — drums, bass, vocals and melody, each with mute, solo and level
• Pads — 16 pads from the loop's slices, with pitch, gain, attack, decay, reverse, choke groups, keyboard play and recording
• Sequencer — melody, chords, rhythm and a kit track on your pads; four pattern slots you can chain; chance per note; scale lock; groove taken from the loop
• Effects — saturation, tempo-synced delay, reverb and a filter with live spectrum and tempo-synced sweeps
• Export — WAV or FLAC (16/24-bit or 32-bit float WAV), seamless loops or loops with tails, slices with markers, stems, MIDI, or a ZIP

Everything runs on your computer. Loopcatcher sends nothing anywhere and only runs on sites you allow.

Please sample responsibly: only use recordings you have the rights to.

## Permission justifications
| Permission | Why |
|---|---|
| sidePanel | The sampler lives in Chrome's side panel next to the video. |
| activeTab | Clicking the toolbar icon lets Loopcatcher listen to that one tab, without any site-wide access. |
| scripting | Starts the small listener on a page you allowed so it can hear that page's player. |
| storage | Saves your settings, recent loops and patterns on this computer. |
| downloads | Saves the WAV/FLAC/MIDI/ZIP files you export. |
| optional host permissions (http/https) | Asked per site only when you choose "Always allow" (so you needn't click the icon on every visit) or allow an embedded player's site. |
| optional tabCapture | Only if you press "Tab audio": records the whole tab when a player can't be read directly. |

Remote code: none. All code ships in the package.
Data usage: Loopcatcher collects no user data (tick none of the data-type boxes).

## Assets
- Icon: `sampler chrome extension/icons/icon128.png`
- Screenshots (1280×800): `store/screenshots/*.png` (made by `tests/store-shots.mjs`)
- Small promo tile (440×280): `store/screenshots/promo-440x280.png`

## Before you submit
1. Privacy policy URL for the Privacy tab: https://github.com/Abhiroop1122/loopcatcher/blob/main/store/PRIVACY.md
2. Run `store/pack.sh` and upload `store/dist/loopcatcher-<version>.zip`.
3. Tick "no data collected" and paste the permission reasons above.
