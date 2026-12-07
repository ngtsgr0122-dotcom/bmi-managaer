'use strict';

/* =========================================================
 * ドラム音源(Web Audio API でその場で合成)
 * 各関数: (ctx, out, time, velocity, opts) => 鳴らしたボイスの GainNode
 * ========================================================= */
const Sounds = (() => {
  const noiseCache = new WeakMap();

  function noiseBuffer(ctx) {
    let buf = noiseCache.get(ctx);
    if (!buf) {
      buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      noiseCache.set(ctx, buf);
    }
    return buf;
  }

  function noise(ctx, t, dur) {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuffer(ctx);
    s.start(t);
    s.stop(t + dur);
    return s;
  }

  // 減衰エンベロープ
  function env(ctx, t, peak, decay, attack = 0.002) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    return g;
  }

  function filter(ctx, type, freq, Q = 0.7) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = Q;
    return f;
  }

  const curveCache = new Map();
  function driveCurve(amount) {
    if (!curveCache.has(amount)) {
      const n = 1024, c = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        c[i] = Math.tanh(x * amount) / Math.tanh(amount);
      }
      curveCache.set(amount, c);
    }
    return curveCache.get(amount);
  }

  function kick(ctx, out, t, v) {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(165, t);
    o.frequency.exponentialRampToValueAtTime(50, t + 0.11);
    const g = env(ctx, t, v, 0.5);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + 0.6);
    // アタックのクリック
    const n = noise(ctx, t, 0.02);
    n.connect(filter(ctx, 'highpass', 2500)).connect(env(ctx, t, v * 0.25, 0.012)).connect(out);
    return g;
  }

  function snare(ctx, out, t, v) {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(200, t);
    o.frequency.exponentialRampToValueAtTime(150, t + 0.08);
    o.connect(env(ctx, t, v * 0.45, 0.11)).connect(out);
    o.start(t); o.stop(t + 0.2);
    const n = noise(ctx, t, 0.3);
    const g = env(ctx, t, v * 0.75, 0.2);
    n.connect(filter(ctx, 'highpass', 1300)).connect(filter(ctx, 'peaking', 3500, 1)).connect(g).connect(out);
    return g;
  }

  function clap(ctx, out, t, v) {
    const n = noise(ctx, t, 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    [0, 0.011, 0.022].forEach((d) => {
      g.gain.setValueAtTime(v * 0.8, t + d);
      g.gain.exponentialRampToValueAtTime(v * 0.08, t + d + 0.009);
    });
    g.gain.setValueAtTime(v * 0.7, t + 0.033);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    n.connect(filter(ctx, 'bandpass', 1500, 1.4)).connect(g).connect(out);
    return g;
  }

  function rim(ctx, out, t, v) {
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = 820;
    const g = env(ctx, t, v * 0.3, 0.035, 0.001);
    o.connect(filter(ctx, 'bandpass', 1800, 3)).connect(g).connect(out);
    o.start(t); o.stop(t + 0.08);
    return g;
  }

  function hat(ctx, out, t, v) {
    const n = noise(ctx, t, 0.1);
    const g = env(ctx, t, v * 0.42, 0.045, 0.001);
    n.connect(filter(ctx, 'highpass', 7500)).connect(filter(ctx, 'peaking', 10000, 1.5)).connect(g).connect(out);
    return g;
  }

  function openHat(ctx, out, t, v) {
    const n = noise(ctx, t, 0.6);
    const g = env(ctx, t, v * 0.38, 0.38, 0.002);
    n.connect(filter(ctx, 'highpass', 7000)).connect(filter(ctx, 'peaking', 9500, 1.2)).connect(g).connect(out);
    return g;
  }

  function shaker(ctx, out, t, v) {
    const n = noise(ctx, t, 0.15);
    const g = env(ctx, t, v * 0.3, 0.06, 0.012);
    n.connect(filter(ctx, 'bandpass', 6000, 0.9)).connect(g).connect(out);
    return g;
  }

  function bass808(ctx, out, t, v, { freq = 55, decay = 1.1 } = {}) {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * 1.8, t);
    o.frequency.exponentialRampToValueAtTime(freq, t + 0.07);
    const sh = ctx.createWaveShaper();
    sh.curve = driveCurve(2.2);
    const g = env(ctx, t, v * 0.85, decay, 0.004);
    o.connect(sh).connect(g).connect(out);
    o.start(t); o.stop(t + decay + 0.1);
    return g;
  }

  // 前の音を止める(オープンハット・808 の「チョーク」)
  function choke(voice, t) {
    if (!voice) return;
    if (voice.gain.cancelAndHoldAtTime) voice.gain.cancelAndHoldAtTime(t);
    else voice.gain.cancelScheduledValues(t);
    voice.gain.setTargetAtTime(0.0001, t, 0.012);
  }

  return { kick, snare, clap, rim, hat, openHat, shaker, bass808, choke };
})();
