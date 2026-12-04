// Loopcatcher — capture dropout filter (loaded before content.js; also used by the tests).
//
// When a page is busy (4K video decode, a background tab, a slow laptop) the
// browser's media pipeline can briefly starve. Chrome then fills the captured
// stream with exact digital silence for a few milliseconds and the music resumes
// where it left off, so every later beat is shifted by the length of the gap.
// Left in, one 23 ms dropout makes a loop that spans it 23 ms too long.
//
// This filter holds back runs of exact zeros and drops them when they are short
// and have music on both sides. Real silence (a pause, a song break, the start of
// a track) is longer, quieter on one side, or not exact zeros, and is kept.
// eslint-disable-next-line no-unused-vars
function createDropoutFilter(sr, write) {
  const MIN = 64; // ≥ 1.5 ms of exact zeros on both channels
  const MAX = Math.round(0.15 * sr); // longer than this is real silence
  const LOUD = 0.003; // ≈ −50 dBFS: music right before and right after
  const zeros = new Float32Array(4096);
  let run = 0; // zero frames held back (not written yet)
  let pre = 0; // level just before the held run
  let long = false; // inside real silence: zeros are written through
  let tailPeak = 0; // peak of the last ~256 written frames
  const stats = { count: 0, frames: 0 };

  function writeZeros(n) {
    while (n > 0) {
      const k = Math.min(n, zeros.length);
      write(zeros.subarray(0, k), zeros.subarray(0, k));
      n -= k;
    }
    tailPeak = 0;
  }

  function writeSeg(l, r, a, b) {
    if (b <= a) return;
    write(l.subarray(a, b), r.subarray(a, b));
    let pk = 0;
    for (let i = Math.max(a, b - 256); i < b; i++) {
      const x = Math.abs(l[i]);
      const y = Math.abs(r[i]);
      if (x > pk) pk = x;
      if (y > pk) pk = y;
    }
    tailPeak = b - a >= 256 ? pk : Math.max(tailPeak, pk);
  }

  function push(l, r) {
    const n = l.length;
    let seg = 0; // start of the segment not written yet
    for (let i = 0; i < n; i++) {
      const z = l[i] === 0 && r[i] === 0;
      if (long) {
        if (!z) long = false;
        continue;
      }
      if (z) {
        if (run === 0) { writeSeg(l, r, seg, i); pre = tailPeak; }
        run++;
        if (run > MAX) { writeZeros(run); run = 0; long = true; seg = i + 1; }
        continue;
      }
      if (run > 0) {
        let post = 0;
        for (let j = i, e = Math.min(n, i + 64); j < e; j++) {
          const x = Math.abs(l[j]);
          const y = Math.abs(r[j]);
          if (x > post) post = x;
          if (y > post) post = y;
        }
        if (run >= MIN && pre > LOUD && post > LOUD) { stats.count++; stats.frames += run; } else writeZeros(run);
        run = 0;
        seg = i;
      }
    }
    if (run === 0) writeSeg(l, r, seg, n);
  }

  // Call at a capture break (ad, stall, new track): forget held zeros.
  function reset() { run = 0; long = false; tailPeak = 0; pre = 0; }

  return { push, reset, stats };
}
