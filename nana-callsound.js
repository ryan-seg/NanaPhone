// Two-way call sound measurements for the 48-hour report.
// Keeps numbers only (frequency balance, gaps, whistles, short sounds): no audio is ever recorded or sent.
// It listens to copies of the call tracks, so it cannot change what anyone hears.

const TICK_MS = 500;
const BLOCK_SEC = 0.01;
const LOUD = 0.01;           // about -40 dB: somebody or something is making a sound
const DEAD = 0.0003;         // about -70 dB: complete silence, quieter than any real room
const QUIET_BLOCKS = 30;     // 300 ms of quiet separates one sound from the next
const MAX_SHORT_SOUNDS = 20;
const MAX_AVG_TICK_MS = 20;  // stop measuring on a device that takes longer than this per tick
const BANDS = { deep: [80, 300], voice: [300, 2000], harsh: [2000, 4000], crisp: [4000, 12000] };

const round = (v, dp = 0) => Number(v.toFixed(dp));
const toDb = rms => 20 * Math.log10(Math.max(rms, 1e-6));

function createMeter(ctx, node) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 32768;
  analyser.smoothingTimeConstant = 0;
  node.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const bins = new Float32Array(analyser.frequencyBinCount);
  const hzPerBin = ctx.sampleRate / analyser.fftSize;
  const blockLen = Math.round(ctx.sampleRate * BLOCK_SEC);
  const totals = {};
  const shortSounds = [];
  let lastTime = ctx.currentTime, tick = 0, lastWhistleHz = 0;
  let block = 0, lastLoud = -1000, runStart = -1, runPeak = 0, runHz = 0, deadRun = 0, loudBeforeDead = false;

  const loudestBin = (fromHz, toHz) => {
    let best = Math.round(fromHz / hzPerBin);
    const end = Math.min(bins.length - 1, Math.round(toHz / hzPerBin));
    for (let i = best; i <= end; i++) if (bins[i] > bins[best]) best = i;
    return best;
  };

  const readSpectrum = (t) => {
    const power = {};
    let sum = 0;
    Object.entries(BANDS).forEach(([name, [lo, hi]]) => {
      let p = 0;
      const end = Math.min(bins.length, Math.round(hi / hzPerBin));
      for (let i = Math.round(lo / hzPerBin); i < end; i++) p += 10 ** (bins[i] / 10);
      power[name] = p;
      sum += p;
    });
    if (!(sum > 0)) return;
    t.spectra++;
    Object.keys(BANDS).forEach(name => { t.bands[name] += power[name] / sum; });

    // Whistle: one very narrow peak standing 25 dB above its surroundings, at the same pitch twice running
    const peak = loudestBin(1200, 9000);
    let around = 0, n = 0;
    for (let off = Math.round(100 / hzPerBin); off < Math.round(400 / hzPerBin); off++) {
      [peak - off, peak + off].forEach(i => { if (i > 0 && i < bins.length) { around += 10 ** (bins[i] / 10); n++; } });
    }
    const hz = peak * hzPerBin;
    const narrow = bins[peak] > -70 && bins[peak] - 10 * Math.log10(around / n + 1e-14) > 25;
    if (narrow && Math.abs(hz - lastWhistleHz) < hz * 0.01) {
      const key = Math.round(hz / 100) * 100;
      t.whistles[key] = (t.whistles[key] || 0) + 1;
    }
    lastWhistleHz = narrow ? hz : 0;
  };

  return {
    node,
    measure(stateKey) {
      const now = ctx.currentTime;
      const fresh = Math.min(samples.length, Math.floor((now - lastTime) * ctx.sampleRate));
      lastTime = now;
      if (fresh < blockLen) return;
      const t = totals[stateKey] ??= {
        blocks: 0, loud: 0, levelSum: 0, clipped: 0, gaps: 0, spectra: 0, whistles: {},
        bands: { deep: 0, voice: 0, harsh: 0, crisp: 0 }
      };
      analyser.getFloatTimeDomainData(samples);
      let loudHere = 0;
      const ended = [];
      for (let i = samples.length - fresh; i + blockLen <= samples.length; i += blockLen) {
        let sq = 0, peak = 0;
        for (let j = i; j < i + blockLen; j++) {
          const v = samples[j];
          sq += v * v;
          if (v > peak) peak = v; else if (-v > peak) peak = -v;
        }
        const rms = Math.sqrt(sq / blockLen);
        block++;
        t.blocks++;
        if (rms >= LOUD) {
          loudHere++;
          t.levelSum += rms;
          if (peak >= 0.985) t.clipped++;
          // Sound that cuts to nothing for 20-150 ms and straight back is choppiness
          if (loudBeforeDead && deadRun >= 2 && deadRun <= 15) t.gaps++;
          if (block - lastLoud > QUIET_BLOCKS) { runStart = block; runPeak = 0; runHz = 0; }
          runPeak = Math.max(runPeak, rms);
          lastLoud = block;
        } else if (runStart >= 0 && block - lastLoud === QUIET_BLOCKS) {
          const ms = (lastLoud - runStart + 1) * 10;
          if (ms >= 60 && ms <= 600) ended.push({ ms, peak: runPeak, hz: runHz, agoMs: (samples.length - i) / ctx.sampleRate * 1000 + QUIET_BLOCKS * 10 + ms });
          runStart = -1;
        }
        if (rms < DEAD) {
          if (!deadRun) loudBeforeDead = block - lastLoud <= 2;
          deadRun++;
        } else if (rms >= LOUD || deadRun > 15) deadRun = 0;
      }
      t.loud += loudHere;

      // The frequency step is the costlier part, so only do it when there is something to look at
      const talking = loudHere * blockLen > fresh * 0.2 && tick++ % 3 === 0;
      // Take a short sound's pitch while it is still in the buffer, not once the quiet after it has passed
      const maybeShort = runStart >= 0 && loudHere > 0 && block - runStart <= 60 + QUIET_BLOCKS;
      let pitchNow = 0;
      if (talking || maybeShort || ended.some(s => !s.hz)) {
        analyser.getFloatFrequencyData(bins);
        if (talking) readSpectrum(t);
        pitchNow = Math.round(loudestBin(100, 4000) * hzPerBin);
        if (maybeShort) runHz = pitchNow;
      }
      ended.forEach(s => {
        shortSounds.push([Math.round((Date.now() - s.agoMs) / 1000), s.ms, s.hz || pitchNow, Math.round(toDb(s.peak))]);
      });
      if (shortSounds.length > MAX_SHORT_SOUNDS) {
        shortSounds.sort((a, b) => b[3] - a[3]).length = MAX_SHORT_SOUNDS;
      }
    },
    disconnect() { try { node.disconnect(analyser); } catch (_) {} },
    summary() {
      const states = {};
      Object.entries(totals).forEach(([key, t]) => {
        const sec = t.blocks * BLOCK_SEC;
        if (sec < 5) return;
        const whistle = Object.entries(t.whistles).sort((a, b) => b[1] - a[1])[0];
        states[key] = {
          sec: Math.round(sec),
          talkPct: Math.round(t.loud / t.blocks * 100),
          levelDb: t.loud ? Math.round(toDb(t.levelSum / t.loud)) : null,
          clippedPct: t.loud ? round(t.clipped / t.loud * 100, 1) : 0,
          gapsPerMin: round(t.gaps / sec * 60, 1),
          bands: t.spectra ? Object.fromEntries(Object.entries(t.bands).map(([k, v]) => [k, Math.round(v / t.spectra * 100)])) : null,
          whistleHz: whistle ? Number(whistle[0]) : null,
          whistleCount: whistle ? whistle[1] : 0
        };
      });
      return { states, shortSounds: shortSounds.sort((a, b) => a[0] - b[0]) };
    }
  };
}

// getPoints() returns what to measure right now: { name: MediaStreamTrack | AudioNode | null }
// getStateKey() labels the current settings, so results with noise cancel on and off stay separate
export function startCallSoundMeter(ctx, getPoints, getStateKey) {
  const taps = {};
  const finished = {};
  let ticks = 0, spentMs = 0, stopped = '';

  const closeTap = (name) => {
    const tap = taps[name];
    if (!tap) return;
    delete taps[name];
    tap.meter.disconnect();
    (finished[name] ??= []).push(tap.meter.summary());
  };

  const refreshTaps = () => {
    const points = getPoints();
    Object.entries(points).forEach(([name, src]) => {
      if (!src || src.readyState === 'ended') {
        closeTap(name);
        return;
      }
      if (taps[name]?.src === src) return;
      closeTap(name);
      const node = src instanceof MediaStreamTrack ? ctx.createMediaStreamSource(new MediaStream([src])) : src;
      taps[name] = { src, meter: createMeter(ctx, node) };
    });
  };

  const timer = setInterval(() => {
    // Never wake the audio engine just to measure; wait until the call is using it
    if (stopped || ctx.state !== 'running') return;
    const began = performance.now();
    try {
      refreshTaps();
      const key = getStateKey();
      Object.values(taps).forEach(t => t.meter.measure(key));
    } catch (err) {
      stopped = String(err?.message || err).slice(0, 60);
    }
    ticks++;
    spentMs += performance.now() - began;
    if (ticks >= 10 && spentMs / ticks > MAX_AVG_TICK_MS) stopped = 'device too busy';
    if (stopped) Object.keys(taps).forEach(closeTap);
  }, TICK_MS);

  return function finish() {
    clearInterval(timer);
    Object.keys(taps).forEach(closeTap);
    const points = {};
    Object.entries(finished).forEach(([name, parts]) => {
      // A track can be replaced mid-call; keep the longest stretch for each setting and the short sounds from all
      const states = {};
      parts.forEach(p => Object.entries(p.states).forEach(([k, s]) => { if (!states[k] || s.sec > states[k].sec) states[k] = s; }));
      const shortSounds = parts.flatMap(p => p.shortSounds).slice(-MAX_SHORT_SOUNDS);
      if (Object.keys(states).length) points[name] = { states, shortSounds };
    });
    return { points, msPerTick: ticks ? round(spentMs / ticks, 1) : null, stopped: stopped || null };
  };
}
