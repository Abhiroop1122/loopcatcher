import { writeFileSync } from 'node:fs';
import { genTrack, wav16 } from './gentrack.mjs';
const dir = process.argv[2];
const T = genTrack({ sr: 48000, seconds: 40 });
writeFileSync(`${dir}/track.wav`, wav16(48000, T.mix));
const T2 = genTrack({ sr: 48000, seconds: 40, bpm: 100, major: true, seed: 11 });
writeFileSync(`${dir}/track2.wav`, wav16(48000, T2.mix));
// a progression that fits both F#m and A major equally well → the panel must say it's unsure
const T3 = genTrack({ sr: 48000, seconds: 30, ambiguous: true });
writeFileSync(`${dir}/track3.wav`, wav16(48000, T3.mix));
const page = (title, artist) => `<!doctype html><html><head><meta charset="utf-8"><title>${title} — ${artist}</title></head>
<body style="background:#111;color:#eee;font-family:sans-serif">
<h1>${title}</h1>
<div class="html5-video-player" id="player">
  <video id="v" src="track.wav" loop controls style="width:480px;height:270px;background:#000"></video>
</div>
<script>
  navigator.mediaSession.metadata = new MediaMetadata({ title: ${JSON.stringify(title)}, artist: ${JSON.stringify(artist)} });
  // simulate YouTube's ad state on the player element
  window.setAd = (on) => document.getElementById('player').classList.toggle('ad-showing', !!on);
</script>
</body></html>`;
writeFileSync(`${dir}/index.html`, page('QA Groove', 'Test Channel'));
writeFileSync(`${dir}/b.html`, page('QA Groove B', 'Second Channel'));
console.log('site ready');

// a bare player (used inside an iframe from another origin) and a page that embeds it
writeFileSync(`${dir}/player.html`, `<!doctype html><html><head><meta charset="utf-8"><title>Embedded Groove</title></head><body style="margin:0;background:#000">
<video id="v" src="track.wav" loop autoplay style="width:100%;height:100%"></video>
<script>navigator.mediaSession.metadata = new MediaMetadata({ title: "Embedded Groove", artist: "Embed Channel" });</script></body></html>`);
writeFileSync(`${dir}/embed.html`, `<!doctype html><html><head><meta charset="utf-8"><title>A blog post with a player</title></head><body style="background:#111;color:#eee;font-family:sans-serif">
<h1>A blog post</h1><p>Some text, then an embedded player from another site:</p>
<iframe id="f" src="http://embed.test:8765/player.html" width="560" height="315" allow="autoplay" style="border:0"></iframe></body></html>`);
