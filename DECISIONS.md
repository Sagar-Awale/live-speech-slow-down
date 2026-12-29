# Decisions

This file records the implementation choices made for the first working framework of **Live speech slow-down**, keeping as close as possible to `README.md`.

## 1. Zero-dependency ES Modules (Node.js + Browser Web Audio)
- **Choice:** Plain JavaScript ES modules for both the audio engine and the demo, using Node's built-in `node:test` runner and `node:http` static server.
- **Why:** Zero external dependencies, no build or bundling step, and the exact same pure audio engine (`src/engine/`) runs directly in Node tests and in the browser's `AudioWorklet` real-time audio thread.

## 2. Pitch-preserving time-stretching via WSOLA
- **Choice:** Waveform Similarity Overlap-Add (`src/engine/wsola.js`) with a 30 ms Hann window (50% COLA overlap, 15 ms synthesis hop) and +/- 12 ms coarse-to-fine normalized cross-correlation search.
- **Why:** WSOLA is the standard low-latency, time-domain method for speech (used in WebRTC NetEq and SoundTouch). It preserves voice pitch accurately without phase-vocoder artifacts, introduces only ~42 ms of baseline lookahead latency, and runs comfortably in real time on a single audio thread.

## 3. Three-state energy VAD for pause shortening
- **Choice:** An RMS energy detector with hangover (`src/engine/vad.js`) that classifies frames into `speech` (stretch), `hangover` (80 ms quiet tail kept at 1.0x so word endings are not stretched or chopped), and `pause` (compressed up to 4x faster when behind live).
- **Why:** Simple, deterministic, and on-device with no ML model weights. Keeping hangover at 1.0x prevents stretching silence while protecting trailing consonants, and compressing pauses only when behind live wins back delay cleanly without eliminating natural rhythm.

## 4. Delay limit and smooth easing
- **Choice:** A `DelayController` (`src/engine/delay-controller.js`) with a default 1000 ms maximum delay, a 25 ms hop-quantization safety margin, and linear easing from `targetStretch` down to `1.0` starting at 70% of the delay budget.
- **Why:** Guarantees delay never crosses the 1 second limit even during long unpaused speech, while avoiding abrupt speed jumps when easing off.

## 5. Extension point for real calling apps
- **Choice:** `src/adapters/call-stream-adapter.js` defines the real-time frame-processing boundary (`onAudioFrame(inputFrame, outputFrame)`) separate from the browser `WebAudioAdapter` (`src/adapters/web-audio-adapter.js`) and `AudioWorkletProcessor` (`src/adapters/slowdown-worklet.js`).
- **Why:** Future calling-app integrations (WebRTC remote tracks, virtual audio devices, or OS audio callbacks) can plug into `SpeechSlowdownEngine` without touching any DSP or demo code.

## 6. Built-in demo sample
- **Choice:** `demo/sample.wav` is a small (~500 KB), 10.8-second synthesized voiced-syllable recording with natural pauses, alongside file upload and microphone input in the demo page.
- **Why:** Lets anyone play a sample immediately out of the box without depending on OS-specific TTS tools or external downloads, while still supporting any local speech recording or live microphone.

## 7. Stop always wins
- **Choice:** Loading a recording or asking for the microphone takes time. If the user presses Stop or starts something else meanwhile, the late result is thrown away, and a microphone that was granted late is switched off again (`_start` in `src/adapters/web-audio-adapter.js`).
- **Why:** A microphone or a sound that stays on after Stop is worse than a click that does nothing.
