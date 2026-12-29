import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechSlowdownEngine } from '../src/engine/index.js';
import { CallStreamAdapter } from '../src/adapters/call-stream-adapter.js';

/**
 * Generate a harmonic voiced speech-like signal at fundamental frequency f0Hz.
 */
function generateVoicedSegment(durationSec, sampleRate, f0Hz, amplitude = 0.4) {
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  const fadeSamples = Math.min(Math.round(0.01 * sampleRate), Math.floor(n / 4));
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const raw =
      0.55 * Math.sin(2 * Math.PI * f0Hz * t) +
      0.28 * Math.sin(2 * Math.PI * 2 * f0Hz * t) +
      0.12 * Math.sin(2 * Math.PI * 3 * f0Hz * t) +
      0.05 * Math.sin(2 * Math.PI * 4 * f0Hz * t);
    let env = 1;
    if (i < fadeSamples) env = i / fadeSamples;
    else if (i > n - fadeSamples) env = (n - i) / fadeSamples;
    out[i] = raw * amplitude * env;
  }
  return out;
}

function generateSilence(durationSec, sampleRate) {
  return new Float32Array(Math.round(durationSec * sampleRate));
}

function concatSegments(segments) {
  const total = segments.reduce((sum, s) => sum + s.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const s of segments) {
    out.set(s, offset);
    offset += s.length;
  }
  return out;
}

/**
 * Stream audio in small real-time chunks (default 128 samples) through the engine.
 */
function streamThroughEngine(engine, audio, chunkSize = 128) {
  const output = new Float32Array(audio.length);
  const delayHistoryMs = [];
  const stretchHistory = [];

  for (let offset = 0; offset < audio.length; offset += chunkSize) {
    const end = Math.min(audio.length, offset + chunkSize);
    const inChunk = audio.subarray(offset, end);
    const outChunk = engine.process(inChunk);
    output.set(outChunk, offset);
    delayHistoryMs.push(engine.getDelayMs());
    stretchHistory.push(engine.getEffectiveStretch());
  }

  return { output, delayHistoryMs, stretchHistory };
}

/**
 * Detect contiguous active (spoken) segments in an audio buffer using 10 ms RMS frames.
 */
function measureActiveSegments(audio, sampleRate, threshold = 0.03) {
  const frameLen = Math.round(0.01 * sampleRate);
  const segments = [];
  let inActive = false;
  let startSample = 0;

  for (let i = 0; i + frameLen <= audio.length; i += frameLen) {
    let sumSq = 0;
    for (let j = 0; j < frameLen; j++) {
      const s = audio[i + j];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / frameLen);
    if (!inActive && rms >= threshold) {
      inActive = true;
      startSample = i;
    } else if (inActive && rms < threshold) {
      inActive = false;
      segments.push({
        startSec: startSample / sampleRate,
        endSec: i / sampleRate,
        durationSec: (i - startSample) / sampleRate,
      });
    }
  }
  if (inActive) {
    segments.push({
      startSec: startSample / sampleRate,
      endSec: audio.length / sampleRate,
      durationSec: (audio.length - startSample) / sampleRate,
    });
  }
  return segments;
}

/**
 * Estimate fundamental pitch (Hz) over a slice of voiced audio via normalized autocorrelation.
 */
function estimatePitchHz(audio, sampleRate, minHz = 80, maxHz = 320) {
  const minLag = Math.floor(sampleRate / maxHz);
  const maxLag = Math.ceil(sampleRate / minHz);
  const windowLen = Math.min(audio.length - maxLag - 1, Math.round(0.25 * sampleRate));
  assert.ok(windowLen > maxLag, 'Audio slice too short for pitch estimation');

  let bestLag = minLag;
  let bestScore = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i < windowLen; i++) {
      const a = audio[i];
      const b = audio[i + lag];
      dot += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const score = dot / Math.sqrt(e1 * e2 + 1e-12);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  return sampleRate / bestLag;
}

test('spoken parts are stretched and measurably slower', () => {
  const sampleRate = 16000;
  const stretchFactor = 1.25;
  const input = concatSegments([
    generateSilence(0.1, sampleRate),
    generateVoicedSegment(1.0, sampleRate, 150),
    generateSilence(1.0, sampleRate),
  ]);

  const engine = new SpeechSlowdownEngine({
    sampleRate,
    stretchFactor,
    maxDelayMs: 1000,
  });

  const { output } = streamThroughEngine(engine, input, 128);
  const active = measureActiveSegments(output, sampleRate);

  assert.equal(active.length, 1, 'Expected one spoken segment in output');
  const duration = active[0].durationSec;
  assert.ok(
    duration >= 1.18 && duration <= 1.32,
    `Expected 1.0s speech stretched by ${stretchFactor}x to be ~1.25s, got ${duration.toFixed(3)}s`
  );
});

test('pitch is preserved when speech is slowed down', () => {
  const sampleRate = 16000;
  const cases = [
    { f0Hz: 140, stretchFactor: 1.25 },
    { f0Hz: 220, stretchFactor: 1.35 },
  ];

  for (const { f0Hz, stretchFactor } of cases) {
    const input = concatSegments([
      generateSilence(0.1, sampleRate),
      generateVoicedSegment(1.2, sampleRate, f0Hz),
      generateSilence(0.8, sampleRate),
    ]);

    const engine = new SpeechSlowdownEngine({
      sampleRate,
      stretchFactor,
      maxDelayMs: 1000,
    });

    const { output } = streamThroughEngine(engine, input, 128);
    const active = measureActiveSegments(output, sampleRate);
    assert.equal(active.length, 1);

    // Measure pitch in the middle of the stretched spoken segment
    const midStart = Math.round((active[0].startSec + 0.35) * sampleRate);
    const midEnd = Math.round((active[0].startSec + 0.85) * sampleRate);
    const measuredHz = estimatePitchHz(output.subarray(midStart, midEnd), sampleRate);

    assert.ok(
      Math.abs(measuredHz - f0Hz) <= 3.0,
      `Expected pitch near ${f0Hz} Hz at ${stretchFactor}x stretch, got ${measuredHz.toFixed(2)} Hz`
    );
  }
});

test('pauses are shortened to win back delay between spoken phrases', () => {
  const sampleRate = 16000;
  const input = concatSegments([
    generateVoicedSegment(1.2, sampleRate, 160),
    generateSilence(0.8, sampleRate),
    generateVoicedSegment(1.2, sampleRate, 160),
    generateSilence(0.8, sampleRate),
  ]);

  const engine = new SpeechSlowdownEngine({
    sampleRate,
    stretchFactor: 1.25,
    maxDelayMs: 1000,
  });

  const { output, delayHistoryMs } = streamThroughEngine(engine, input, 128);
  const active = measureActiveSegments(output, sampleRate);
  assert.equal(active.length, 2, 'Expected two spoken segments separated by a pause');

  const outputPauseSec = active[1].startSec - active[0].endSec;
  assert.ok(
    outputPauseSec < 0.65,
    `Expected 0.8s pause to be shortened to win back time, got ${outputPauseSec.toFixed(3)}s`
  );

  // Check delay before second phrase starts (~2.0s into input)
  const chunkIndexAt2s = Math.floor((2.0 * sampleRate) / 128);
  const delayAfterPause = delayHistoryMs[chunkIndexAt2s];
  assert.ok(
    delayAfterPause < 100,
    `Expected delay to recover near baseline during pause, got ${delayAfterPause.toFixed(1)} ms`
  );
});

test('delay stays within the 1 second limit and eases off stretching when there are no pauses', () => {
  const sampleRate = 16000;
  const maxDelayMs = 1000;
  const input = generateVoicedSegment(12.0, sampleRate, 155);

  const engine = new SpeechSlowdownEngine({
    sampleRate,
    stretchFactor: 1.3,
    maxDelayMs,
  });

  const { delayHistoryMs, stretchHistory } = streamThroughEngine(engine, input, 128);
  const peakDelayMs = Math.max(...delayHistoryMs);

  assert.ok(
    peakDelayMs <= maxDelayMs,
    `Delay exceeded limit: peak ${peakDelayMs.toFixed(1)} ms > ${maxDelayMs} ms`
  );

  // Early in the speech (around 1.0s), stretching should be active near 1.3x
  const earlyIdx = Math.floor((1.0 * sampleRate) / 128);
  assert.ok(
    stretchHistory[earlyIdx] >= 1.25,
    `Expected active stretching early in speech, got ${stretchHistory[earlyIdx].toFixed(3)}`
  );

  // Late in continuous unpaused speech (around 10.0s), stretching should have eased off near 1.0x
  const lateIdx = Math.floor((10.0 * sampleRate) / 128);
  assert.ok(
    stretchHistory[lateIdx] <= 1.05,
    `Expected stretching to ease off near limit, got ${stretchHistory[lateIdx].toFixed(3)}`
  );
});

test('long recording does not drift behind live over 2 minutes', () => {
  const sampleRate = 16000;
  const maxDelayMs = 1000;
  const chunksPerSec = sampleRate / 128;

  // Build 120 seconds of alternating 1.5s speech and 0.5s pauses (60 cycles)
  const segments = [];
  for (let i = 0; i < 60; i++) {
    const f0 = 135 + (i % 5) * 12;
    segments.push(generateVoicedSegment(1.5, sampleRate, f0));
    segments.push(generateSilence(0.5, sampleRate));
  }
  const input = concatSegments(segments);

  const adapter = new CallStreamAdapter({
    sampleRate,
    stretchFactor: 1.2,
    maxDelayMs,
  });

  const delayHistoryMs = [];
  const outChunk = new Float32Array(128);
  for (let offset = 0; offset + 128 <= input.length; offset += 128) {
    adapter.onAudioFrame(input.subarray(offset, offset + 128), outChunk);
    delayHistoryMs.push(adapter.getStatus().delayMs);
  }

  const peakDelayMs = Math.max(...delayHistoryMs);
  assert.ok(
    peakDelayMs <= maxDelayMs,
    `Long recording exceeded delay limit: peak ${peakDelayMs.toFixed(1)} ms`
  );

  const windowCount = Math.floor(20 * chunksPerSec);
  const first20s = delayHistoryMs.slice(Math.floor(2 * chunksPerSec), Math.floor(2 * chunksPerSec) + windowCount);
  const last20s = delayHistoryMs.slice(-windowCount);

  const avgFirst = first20s.reduce((a, b) => a + b, 0) / first20s.length;
  const avgLast = last20s.reduce((a, b) => a + b, 0) / last20s.length;
  const minLast = Math.min(...last20s);

  assert.ok(
    Math.abs(avgLast - avgFirst) < 25,
    `Detected drift over 2 minutes: first 20s avg ${avgFirst.toFixed(1)} ms vs last 20s avg ${avgLast.toFixed(1)} ms`
  );
  assert.ok(
    minLast < 100,
    `Delay failed to recover during pauses at end of 2-minute recording: min ${minLast.toFixed(1)} ms`
  );
});
