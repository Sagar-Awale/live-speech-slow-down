import { VoiceActivityDetector } from './vad.js';
import { WsolaSynthesizer } from './wsola.js';
import { DelayController } from './delay-controller.js';

/**
 * Pure, UI-independent streaming audio engine for live speech slow-down.
 *
 * Accepts incoming mono PCM chunks as they arrive and emits real-time output
 * chunks of the same size. Stretches spoken parts without changing pitch,
 * shortens silences to win back delay, and enforces a strict maximum delay.
 */
export class SpeechSlowdownEngine {
  /**
   * @param {object} [options]
   * @param {number} [options.sampleRate=48000] Sample rate in Hz
   * @param {number} [options.stretchFactor=1.2] Desired speech stretch (>1 = slower, e.g. 1.2 = 20% slower)
   * @param {number} [options.maxDelayMs=1000] Maximum delay behind live in ms
   * @param {number} [options.windowMs=30] WSOLA window size in ms
   * @param {number} [options.searchMs=12] WSOLA pitch-alignment search range in ms
   * @param {number} [options.silenceThreshold=0.012] RMS silence threshold
   * @param {number} [options.hangoverMs=80] Speech hangover before shortening pauses
   * @param {number} [options.pauseCompressionStretch=0.25] Stretch factor during pauses when catching up
   */
  constructor({
    sampleRate = 48000,
    stretchFactor = 1.2,
    maxDelayMs = 1000,
    windowMs = 30,
    searchMs = 12,
    silenceThreshold = 0.012,
    hangoverMs = 80,
    pauseCompressionStretch = 0.25,
  } = {}) {
    this.sampleRate = sampleRate;

    this._wsola = new WsolaSynthesizer({ sampleRate, windowMs, searchMs });
    this._vad = new VoiceActivityDetector({ sampleRate, silenceThreshold, hangoverMs });

    // Minimum lookahead required to synthesize a WSOLA frame
    this._minLookaheadSamples = this._wsola.windowSize + this._wsola.searchRange;
    const minLatencyMs = (this._minLookaheadSamples / sampleRate) * 1000;

    this._delayController = new DelayController({
      targetStretch: stretchFactor,
      maxDelayMs,
      minLatencyMs,
      pauseCompressionStretch,
    });

    // Dynamic input FIFO buffer with monotonic global sample indexing
    this._inputBuf = new Float32Array(Math.max(16384, sampleRate * 2));
    this._inputLen = 0;
    this._baseSampleIndex = 0;
    this._totalInputSamples = 0;

    // Synthesis cursors in global input sample coordinates
    this._readPos = 0;
    this._prevAnalysisPos = -1;
    this._primed = false;

    // Output FIFO buffer
    this._outputBuf = new Float32Array(Math.max(4096, this._wsola.hopSize * 8));
    this._outputHead = 0;
    this._outputTail = 0;

    // Live telemetry
    this._effectiveStretch = 1.0;
    this._lastIsSpeech = false;
  }

  /**
   * Process one incoming chunk of mono audio and return an output chunk of the same length.
   *
   * @param {Float32Array} inputChunk
   * @returns {Float32Array}
   */
  process(inputChunk) {
    const out = new Float32Array(inputChunk.length);
    this.processInto(inputChunk, out);
    return out;
  }

  /**
   * Allocation-free variant for real-time audio threads (e.g. AudioWorklet).
   *
   * @param {Float32Array} inputChunk
   * @param {Float32Array} outputChunk Must have same length as inputChunk
   */
  processInto(inputChunk, outputChunk) {
    const n = inputChunk.length;
    if (n === 0) return;

    this._appendInput(inputChunk);

    // Synthesize hops until we have enough output samples to fill outputChunk
    while (this._outputAvailable() < n) {
      const availableAhead = this._totalInputSamples - this._readPos;
      if (availableAhead < this._minLookaheadSamples) {
        // Still priming initial lookahead (~42 ms)
        break;
      }

      this._primed = true;
      this._synthesizeNextHop();
    }

    // Emit output samples (zero-padded during initial priming)
    const avail = this._outputAvailable();
    if (avail >= n) {
      for (let i = 0; i < n; i++) {
        outputChunk[i] = this._outputBuf[this._outputHead + i];
      }
      this._outputHead += n;
      this._compactOutputIfNeeded();
    } else {
      const pad = n - avail;
      for (let i = 0; i < pad; i++) {
        outputChunk[i] = 0;
      }
      for (let i = 0; i < avail; i++) {
        outputChunk[pad + i] = this._outputBuf[this._outputHead + i];
      }
      this._outputHead = 0;
      this._outputTail = 0;
    }

    this._compactInputIfNeeded();
  }

  /**
   * Current delay behind live in milliseconds.
   * @returns {number}
   */
  getDelayMs() {
    if (!this._primed) {
      return (this._totalInputSamples / this.sampleRate) * 1000;
    }
    const delaySamples = Math.max(
      0,
      this._totalInputSamples - this._readPos + this._outputAvailable()
    );
    return (delaySamples / this.sampleRate) * 1000;
  }

  /**
   * Effective stretch factor applied to the most recent hop.
   * @returns {number}
   */
  getEffectiveStretch() {
    return this._effectiveStretch;
  }

  /**
   * Whether the most recent hop was classified as speech.
   * @returns {boolean}
   */
  isSpeech() {
    return this._lastIsSpeech;
  }

  getTargetStretch() {
    return this._delayController.targetStretch;
  }

  setStretchFactor(stretchFactor) {
    this._delayController.setTargetStretch(stretchFactor);
  }

  getMaxDelayMs() {
    return this._delayController.maxDelayMs;
  }

  setMaxDelayMs(maxDelayMs) {
    this._delayController.setMaxDelayMs(maxDelayMs);
  }

  reset() {
    this._inputLen = 0;
    this._baseSampleIndex = 0;
    this._totalInputSamples = 0;
    this._readPos = 0;
    this._prevAnalysisPos = -1;
    this._primed = false;
    this._outputHead = 0;
    this._outputTail = 0;
    this._effectiveStretch = 1.0;
    this._lastIsSpeech = false;
    this._wsola.reset();
    this._vad.reset();
  }

  _synthesizeNextHop() {
    const hop = this._wsola.hopSize;
    const win = this._wsola.windowSize;
    const nomGlobal = Math.round(this._readPos);
    const nomLocal = nomGlobal - this._baseSampleIndex;

    const frameState = this._vad.classify(this._inputBuf, nomLocal, win, hop);
    const isSpeech = frameState !== 'pause';
    this._lastIsSpeech = isSpeech;

    const currentDelayMs = this.getDelayMs();
    const effectiveStretch = this._delayController.computeEffectiveStretch(currentDelayMs, frameState);
    this._effectiveStretch = effectiveStretch;

    let chosenLocal;
    if (this._prevAnalysisPos < 0) {
      chosenLocal = Math.max(0, Math.min(this._inputLen - win, nomLocal));
    } else {
      const templateLocal = this._prevAnalysisPos + hop - this._baseSampleIndex;
      chosenLocal = this._wsola.findBestMatch(
        this._inputBuf,
        this._inputLen,
        nomLocal,
        templateLocal,
        isSpeech
      );
    }

    this._ensureOutputCapacity(hop);
    this._wsola.synthesizeHop(this._inputBuf, chosenLocal, this._outputBuf, this._outputTail);
    this._outputTail += hop;

    this._prevAnalysisPos = chosenLocal + this._baseSampleIndex;

    // Advance nominal input read cursor; never advance past live minus lookahead
    const maxReadPos = this._totalInputSamples - this._minLookaheadSamples;
    const step = hop / effectiveStretch;
    this._readPos = Math.min(maxReadPos, this._readPos + step);
  }

  _appendInput(chunk) {
    const needed = this._inputLen + chunk.length;
    if (needed > this._inputBuf.length) {
      const nextCap = Math.max(needed, this._inputBuf.length * 2);
      const nextBuf = new Float32Array(nextCap);
      nextBuf.set(this._inputBuf.subarray(0, this._inputLen));
      this._inputBuf = nextBuf;
    }
    this._inputBuf.set(chunk, this._inputLen);
    this._inputLen += chunk.length;
    this._totalInputSamples += chunk.length;
  }

  _compactInputIfNeeded() {
    const safeGlobal = Math.min(
      this._prevAnalysisPos >= 0 ? this._prevAnalysisPos : this._readPos,
      Math.floor(this._readPos) - this._wsola.searchRange
    );
    const drop = Math.floor(safeGlobal) - this._baseSampleIndex;
    if (drop >= 4096) {
      this._inputBuf.copyWithin(0, drop, this._inputLen);
      this._inputLen -= drop;
      this._baseSampleIndex += drop;
    }
  }

  _outputAvailable() {
    return this._outputTail - this._outputHead;
  }

  _ensureOutputCapacity(extra) {
    if (this._outputTail + extra <= this._outputBuf.length) {
      return;
    }
    const avail = this._outputAvailable();
    if (avail + extra <= this._outputBuf.length) {
      this._outputBuf.copyWithin(0, this._outputHead, this._outputTail);
      this._outputHead = 0;
      this._outputTail = avail;
      return;
    }
    const nextBuf = new Float32Array(Math.max(this._outputBuf.length * 2, avail + extra));
    nextBuf.set(this._outputBuf.subarray(this._outputHead, this._outputTail));
    this._outputBuf = nextBuf;
    this._outputHead = 0;
    this._outputTail = avail;
  }

  _compactOutputIfNeeded() {
    if (this._outputHead === this._outputTail) {
      this._outputHead = 0;
      this._outputTail = 0;
    } else if (this._outputHead >= 2048) {
      const avail = this._outputAvailable();
      this._outputBuf.copyWithin(0, this._outputHead, this._outputTail);
      this._outputHead = 0;
      this._outputTail = avail;
    }
  }
}
