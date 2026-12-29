import { WebAudioAdapter } from '../src/adapters/web-audio-adapter.js';

const MAX_DELAY_MS = 1000;

const playSampleBtn = document.getElementById('play-sample');
const fileInput = document.getElementById('file-input');
const micBtn = document.getElementById('mic-btn');
const stopBtn = document.getElementById('stop-btn');
const slowdownSlider = document.getElementById('slowdown-slider');
const slowdownValue = document.getElementById('slowdown-value');
const delayValue = document.getElementById('delay-value');
const delayBar = document.getElementById('delay-bar');
const statusText = document.getElementById('status-text');

function formatSlowdown(factor) {
  const pct = Math.round((factor - 1) * 100);
  return pct <= 0 ? 'Normal (1.00×)' : `${pct}% slower`;
}

function updateDelayUI(delayMs, maxDelayMs) {
  const clamped = Math.max(0, Math.min(maxDelayMs, Math.round(delayMs)));
  delayValue.textContent = `${clamped} ms / ${maxDelayMs} ms`;
  const pct = (clamped / maxDelayMs) * 100;
  delayBar.style.width = `${pct.toFixed(1)}%`;
  delayBar.classList.toggle('near-limit', pct >= 70);
}

function setRunningState(running, label) {
  stopBtn.disabled = !running;
  statusText.textContent = label;
  if (!running) {
    updateDelayUI(0, MAX_DELAY_MS);
  }
}

const adapter = new WebAudioAdapter({
  stretchFactor: Number(slowdownSlider.value),
  maxDelayMs: MAX_DELAY_MS,
  onStatus: ({ delayMs, maxDelayMs }) => {
    updateDelayUI(delayMs, maxDelayMs);
  },
  onEnded: () => {
    setRunningState(false, 'Finished playback.');
  },
});

slowdownSlider.addEventListener('input', () => {
  const value = Number(slowdownSlider.value);
  slowdownValue.textContent = formatSlowdown(value);
  adapter.setStretchFactor(value);
});

playSampleBtn.addEventListener('click', async () => {
  try {
    setRunningState(true, 'Playing sample recording...');
    const res = await fetch('/demo/sample.wav');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buffer = await res.arrayBuffer();
    await adapter.playArrayBuffer(buffer);
  } catch (err) {
    setRunningState(false, `Could not play sample: ${err.message}`);
  }
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  try {
    setRunningState(true, `Playing ${file.name}...`);
    const buffer = await file.arrayBuffer();
    await adapter.playArrayBuffer(buffer);
  } catch (err) {
    setRunningState(false, `Could not play file: ${err.message}`);
  } finally {
    fileInput.value = '';
  }
});

micBtn.addEventListener('click', async () => {
  try {
    setRunningState(true, 'Listening to microphone (use headphones to avoid echo)...');
    await adapter.startMicrophone();
  } catch (err) {
    setRunningState(false, `Microphone unavailable: ${err.message}`);
  }
});

stopBtn.addEventListener('click', () => {
  adapter.stop();
  setRunningState(false, 'Stopped.');
});

slowdownValue.textContent = formatSlowdown(Number(slowdownSlider.value));
updateDelayUI(0, MAX_DELAY_MS);
