/* Loopcatcher — project site. Vanilla, no dependencies. */
(() => {
  'use strict';
  const d = document;
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  let reduce = mq.matches;
  const hasIO = 'IntersectionObserver' in window;

  /* Header: hairline once scrolled */
  const header = d.querySelector('.site-header');
  const onScroll = () => header.classList.toggle('is-scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* Mobile menu */
  const toggle = d.querySelector('.nav-toggle');
  const nav = d.getElementById('nav');
  const setNav = (open) => {
    toggle.setAttribute('aria-expanded', open);
    toggle.textContent = open ? 'Close' : 'Menu';
    header.classList.toggle('nav-open', open);
  };
  toggle.addEventListener('click', () => setNav(toggle.getAttribute('aria-expanded') !== 'true'));
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && header.classList.contains('nav-open')) { setNav(false); toggle.focus(); }
  });

  if (hasIO) {
    /* Current section in the nav */
    const links = new Map();
    nav.querySelectorAll('a[href^="#"]').forEach((a) => links.set(a.hash.slice(1), a));
    const spy = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        links.forEach((a) => a.removeAttribute('aria-current'));
        const a = links.get(e.target.id);
        if (a) a.setAttribute('aria-current', 'true');
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    links.forEach((a, id) => { const s = d.getElementById(id); if (s) spy.observe(s); });

    /* Reveal on scroll: only elements still below the fold, so nothing flashes */
    if (!reduce) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
        });
      }, { rootMargin: '0px 0px -6% 0px' });
      d.querySelectorAll('[data-reveal]').forEach((el) => {
        if (el.getBoundingClientRect().top < innerHeight) return;
        const sib = [...el.parentNode.children].filter((c) => c.hasAttribute('data-reveal'));
        el.style.setProperty('--i', Math.min(sib.indexOf(el), 5));
        el.classList.add('rv');
        io.observe(el);
      });
    }
  }

  /* Install: preselect the visitor's system */
  const ua = navigator.userAgent;
  const plat = ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '').toLowerCase();
  const os = /CrOS|Android|iPhone|iPad/.test(ua) ? '' : plat.includes('mac') ? 'mac' : plat.includes('linux') ? 'lin' : '';
  if (os) d.getElementById('os-' + os).checked = true;

  /* Copy buttons */
  d.querySelectorAll('[data-copy]').forEach((b) => {
    b.addEventListener('click', async () => {
      const text = b.dataset.copy;
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch (_) {
        const t = d.createElement('textarea');
        t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0';
        d.body.appendChild(t); t.select();
        try { ok = d.execCommand('copy'); } catch (_) { /* ignore */ }
        t.remove();
      }
      b.textContent = ok ? 'Copied' : 'Press Ctrl+C';
      b.classList.toggle('ok', ok);
      clearTimeout(b._t);
      b._t = setTimeout(() => { b.textContent = 'Copy'; b.classList.remove('ok'); }, 1600);
    });
  });

  /* Screenshot tabs */
  const tl = d.querySelector('[role="tablist"]');
  if (tl) {
    const tabs = [...tl.querySelectorAll('[role="tab"]')];
    const select = (tab, focus) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', on);
        t.tabIndex = on ? 0 : -1;
        d.getElementById(t.getAttribute('aria-controls')).hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((t) => t.addEventListener('click', () => select(t)));
    tl.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(d.activeElement);
      const keys = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 };
      if (i < 0 || !(e.key in keys)) return;
      e.preventDefault();
      select(tabs[(keys[e.key] + tabs.length) % tabs.length], true);
    });
    select(tabs[0]);
    const warm = () => d.querySelectorAll('.shot img').forEach((img) => { new Image().src = img.src; });
    tl.addEventListener('pointerenter', warm, { once: true });
    tl.addEventListener('focusin', warm, { once: true });
  }

  /* Hero waveform */
  const cv = d.getElementById('wave');
  if (cv && cv.getContext) wave(cv);

  function wave(cv) {
    const ctx = cv.getContext('2d');
    const deck = d.getElementById('deck');
    const tIn = d.getElementById('t-in');
    const tOut = d.getElementById('t-out');
    const btn = d.getElementById('grab');
    const BPM = 124, SPB = 60 / BPM;
    const LOOP = 8;       // beats in the loop (2 bars)
    const V = 0.55;       // scroll speed in beats per second (slower than real time)
    const ANIM = 0.65;    // seconds for the region to glide into place
    const B0 = 32, T0 = 1;  // first grab lands on beat 32 at t = 1 s
    const b0 = B0 - V * T0;
    const C = {
      bg: '#171717', reg: '#1d1d1d', beat: '#1f1f1f', bar: '#2a2a2a',
      dim: '#454545', mid: '#8a8a8a', hot: '#e6e6e6', num: '#5e5e5e', acc: '#f2a541'
    };
    const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

    let dpr = 1, Wd = 0, Hd = 0, nowD = 0, bpD = 1, pitchD = 3, barD = 2, rulerD = 18, colB = 1;
    let t = 0, last = 0, raf = 0, onScreen = true;
    let from = [B0, B0], to = [B0, B0], gT = -1, endB = -1;

    const bNow = () => b0 + V * t;
    const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
    const hash = (n) => {
      n = Math.imul(n ^ 0x5bd1e995, 0x27d4eb2d); n ^= n >>> 15;
      n = Math.imul(n, 0x165667b1); n ^= n >>> 13;
      return (n >>> 0) / 4294967296;
    };
    const fmt = (s) => {
      const cs = Math.round(s * 100), m = Math.floor(cs / 6000), r = (cs % 6000) / 100;
      return m + ':' + (r < 10 ? '0' : '') + r.toFixed(2);
    };

    // A beat-like signal: kick, snare, hats and a bed, varied per bar. b in beats.
    const hit = (p, at, k) => (p >= at ? Math.exp(-(p - at) * k) : 0);
    function amp(b, col) {
      const bar = Math.floor(b / 4), p = b - bar * 4, v = hash(bar * 131 + 7);
      let k = Math.max(hit(p, 0, 5), hit(p, 2, 5));
      if (v > 0.55) k = Math.max(k, 0.8 * hit(p, 2.5, 6));
      if (v < 0.25) k = Math.max(k, 0.7 * hit(p, 3.5, 6));
      let s = 0.8 * Math.max(hit(p, 1, 4), hit(p, 3, 4));
      if (v > 0.8) s = Math.max(s, 0.45 * hit(p, 3.75, 7));
      const e = (p * 2) % 1;
      const h = (0.22 + 0.12 * hash(col * 3 + 1)) * Math.exp(-e * 7);
      const bed = 0.16 + 0.07 * Math.sin(b * 0.785 + bar) + 0.05 * hash(bar);
      const a = 1 - (1 - k) * (1 - s) * (1 - h) * (1 - bed);
      return Math.min(1, Math.pow(a, 0.85) * (0.68 + 0.32 * hash(col)));
    }

    function region() {
      if (gT < 0) return null;
      const k = Math.min(1, (t - gT) / ANIM), e = ease(k);
      return [from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e, k];
    }

    function grab(E, instant) {
      const r = region();
      from = r ? [r[0], r[1]] : [E, E];
      to = [E - LOOP, E];
      gT = instant ? t - ANIM : t;
      endB = E;
      tIn.textContent = fmt((E - LOOP) * SPB);
      tOut.textContent = fmt(E * SPB);
      if (!instant && btn) {
        btn.classList.add('hit');
        setTimeout(() => btn.classList.remove('hit'), 220);
      }
    }

    function size() {
      dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) return;
      Wd = Math.round(w * dpr); Hd = Math.round(h * dpr);
      cv.width = Wd; cv.height = Hd;
      const bars = w < 560 ? 5 : 6;
      nowD = Math.round((w - (w < 560 ? 22 : 40)) * dpr);
      bpD = nowD / (bars * 4);
      pitchD = Math.round(3 * dpr);
      barD = pitchD - Math.max(1, Math.round(dpr));
      rulerD = Math.round(20 * dpr);
      colB = pitchD / bpD;
      ctx.font = '500 ' + Math.round(10 * dpr) + 'px ' + FONT;
    }

    function draw() {
      if (!Wd) return;
      const bn = bNow();
      const oD = Math.round(nowD - bn * bpD);        // x of beat 0, snapped to device pixels
      const X = (b) => Math.round(oD + b * bpD);
      const one = Math.max(1, Math.round(dpr));
      const cy = Math.round((rulerD + Hd) / 2);
      const maxA = (Hd - rulerD) / 2 - Math.round(8 * dpr);
      const r = region();
      let xa = -1, xb = -1, k = 1, px = -1;
      if (r) { xa = X(r[0]); xb = X(r[1]); k = r[2]; }

      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, Wd, Hd);
      if (r && xb > xa) {
        ctx.fillStyle = C.reg;
        ctx.fillRect(xa, 0, xb - xa, Hd);
        ctx.fillStyle = 'rgba(242,165,65,.13)';
        ctx.fillRect(xa, 0, xb - xa, rulerD);
        if (k < 1) {
          ctx.fillStyle = 'rgba(242,165,65,' + (0.09 * (1 - k)).toFixed(3) + ')';
          ctx.fillRect(xa, rulerD, xb - xa, Hd - rulerD);
        }
      }

      // Beat grid, bar lines and bar numbers in the ruler
      const bL = Math.ceil(-oD / bpD);
      ctx.textBaseline = 'middle';
      for (let b = bL; b <= bn; b++) {
        const x = X(b);
        if (b % 4 === 0) {
          ctx.fillStyle = C.bar;
          ctx.fillRect(x, 0, one, Hd);
          const inside = r && x >= xa - 1 && x < xb - 2;
          ctx.fillStyle = inside ? C.hot : C.num;
          ctx.fillText(String(b / 4 + 1), x + Math.round(5 * dpr), Math.round(rulerD / 2 + dpr));
        } else {
          ctx.fillStyle = C.beat;
          ctx.fillRect(x, rulerD, one, Hd - rulerD);
        }
      }
      ctx.fillStyle = C.bar;
      ctx.fillRect(0, rulerD, Wd, one);

      // Playhead position (after the region has settled)
      let pa = 0;
      if (r && k >= 1) {
        const since = t - gT - ANIM;
        if (since >= 0) {
          px = Math.round(xa + (((since / (LOOP * SPB)) % 1) * (xb - xa)));
          pa = Math.min(1, since / 0.15);
        }
      }

      // Mirrored bar waveform, fixed to content so it scrolls crisply
      const c0 = Math.max(0, Math.floor(-oD / pitchD));
      for (let c = c0; ; c++) {
        const x = oD + c * pitchD;
        if (x + barD > nowD) break;
        if (x < -barD) continue;
        const a = amp(c * colB + colB / 2, c);
        const h = Math.max(one, Math.round(a * maxA));
        const xm = x + barD / 2;
        ctx.fillStyle = r && xm >= xa && xm < xb ? (px >= 0 && xm < px ? C.hot : C.mid) : C.dim;
        ctx.fillRect(x, cy - h, barD, h * 2);
      }

      // Not yet recorded: dashed centre line after "now"
      ctx.fillStyle = '#333';
      const dash = Math.round(3 * dpr);
      for (let x = nowD + dash * 2; x < Wd; x += dash * 2) ctx.fillRect(x, cy, dash, one);

      // Older audio fades out on the left
      const fw = Math.round(64 * dpr);
      const g = ctx.createLinearGradient(0, 0, fw, 0);
      g.addColorStop(0, 'rgba(23,23,23,1)');
      g.addColorStop(1, 'rgba(23,23,23,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, fw, Hd);

      // Loop brackets with grips
      if (r && xb - xa > 1) {
        const lw = Math.max(2, Math.round(1.5 * dpr)), sw = Math.round(7 * dpr);
        const gw = Math.round(6 * dpr), gh = Math.round(22 * dpr);
        ctx.fillStyle = C.acc;
        ctx.fillRect(xa, 0, lw, Hd);
        ctx.fillRect(xa, Hd - lw, sw, lw);
        ctx.fillRect(xb - lw, 0, lw, Hd);
        ctx.fillRect(xb - sw, Hd - lw, sw, lw);
        for (const x of [xa + lw / 2, xb - lw / 2]) {
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(Math.round(x - gw / 2), cy - gh / 2, gw, gh, gw / 2);
          else ctx.rect(Math.round(x - gw / 2), cy - gh / 2, gw, gh);
          ctx.fill();
        }
      }

      // Playhead
      if (px >= 0) {
        ctx.globalAlpha = pa;
        ctx.fillStyle = C.hot;
        ctx.fillRect(px, rulerD, one, Hd - rulerD);
        ctx.globalAlpha = 1;
      }
    }

    function tick() {
      const E = Math.floor(bNow() / 4) * 4;
      if (E >= (endB < 0 ? B0 : endB + LOOP)) grab(E);
    }

    function still() {
      // A single settled frame for reduced motion: loop in place, playhead part-way.
      gT = -1; endB = -1;
      t = T0; grab(B0, true);
      t = T0 + 0.42 * LOOP * SPB;
      draw();
    }

    const running = () => onScreen && !d.hidden && !reduce;
    function frame(now) {
      raf = 0;
      t += last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      tick();
      draw();
      if (running()) raf = requestAnimationFrame(frame);
    }
    function update() {
      const run = running();
      deck.classList.toggle('paused', !run);
      if (run && !raf) { last = 0; raf = requestAnimationFrame(frame); }
      if (!run && raf) { cancelAnimationFrame(raf); raf = 0; }
    }

    btn.addEventListener('click', () => {
      grab(Math.floor(bNow() / 4) * 4, reduce);
      if (reduce) draw();
    });

    size();
    if (reduce) still(); else draw();

    if ('ResizeObserver' in window) new ResizeObserver(() => { size(); draw(); }).observe(cv);
    else addEventListener('resize', () => { size(); draw(); });
    if (hasIO) new IntersectionObserver((es) => { onScreen = es[0].isIntersecting; update(); }).observe(cv);
    d.addEventListener('visibilitychange', update);
    const onMotion = (e) => { reduce = e.matches; if (reduce) still(); update(); };
    if (mq.addEventListener) mq.addEventListener('change', onMotion);
    update();
  }
})();
