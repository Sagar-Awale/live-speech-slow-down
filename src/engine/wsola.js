/**
 * Waveform Similarity Overlap-Add (WSOLA) frame matcher and Hann window synthesizer.
 *
 * Stretches or compresses speech in the time domain while preserving pitch by
 * aligning each new frame to the natural waveform continuation of the previous frame.
 */
export class WsolaSynthesizer {
  /**
   * @param {object} [options]
   * @param {number} [options.sampleRate=48000]
   * @param {number} [options.windowMs=30] Hann window length in ms (>= 2 pitch periods)
   * @param {number} [options.searchMs=12] +/- search tolerance in ms (~1 pitch period of 80 Hz voice)
   */
  constructor({
    sampleRate = 48000,
    windowMs = 30,
    searchMs = 12,
  } = {}) {
    this.sampleRate = sampleRate;
    // Ensure even window size so 50% Hann overlap sums identically to 1.0 (COLA)
    let win = Math.round((windowMs / 1000) * sampleRate);
    if (win % 2 !== 0) win += 1;
    this.windowSize = Math.max(64, win);
    this.hopSize = this.windowSize / 2;
    this.searchRange = Math.max(16, Math.round((searchMs / 1000) * sampleRate));
    // Coarse-to-fine stride keeps CPU low at high sample rates (e.g. 48 kHz)
    this.coarseStride = sampleRate >= 32000 ? 4 : sampleRate >= 16000 ? 2 : 1;

    this.window = new Float32Array(this.windowSize);
    for (let i = 0; i < this.windowSize; i++) {
      this.window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / this.windowSize));
    }

    // Second half of the previous windowed frame, waiting to be overlap-added
    this._overlapTail = new Float32Array(this.hopSize);
  }

  /**
   * Find the local offset in [nomIdx - searchRange, nomIdx + searchRange]
   * whose first hop best matches the natural continuation template at templateIdx.
   *
   * @param {Float32Array} buffer Input sample buffer
   * @param {number} bufLength Valid length in buffer
   * @param {number} nomIdx Nominal start index in buffer
   * @param {number} templateIdx Natural continuation start index in buffer
   * @param {boolean} matchWaveform Whether to run cross-correlation (skip during silence)
   * @returns {number} Best start index in buffer
   */
  findBestMatch(buffer, bufLength, nomIdx, templateIdx, matchWaveform) {
    const minIdx = Math.max(0, nomIdx - this.searchRange);
    const maxIdx = Math.min(bufLength - this.windowSize, nomIdx + this.searchRange);
    if (minIdx > maxIdx) {
      return Math.max(0, Math.min(bufLength - this.windowSize, nomIdx));
    }

    const clampedNom = Math.max(minIdx, Math.min(maxIdx, nomIdx));
    if (!matchWaveform) {
      return clampedNom;
    }

    if (templateIdx < 0 || templateIdx + this.hopSize > bufLength) {
      return clampedNom;
    }

    // If natural continuation is already at the nominal target, correlation is 1.0
    if (templateIdx === clampedNom) {
      return clampedNom;
    }

    const corrLen = this.hopSize;
    const stride = this.coarseStride;

    // Check template energy; if near silent, avoid noisy 0/0 correlation
    let templateEnergy = 0;
    for (let i = 0; i < corrLen; i += stride) {
      const t = buffer[templateIdx + i];
      templateEnergy += t * t;
    }
    if (templateEnergy < 1e-8) {
      return clampedNom;
    }

    let bestIdx = clampedNom;
    let bestScore = -Infinity;

    // Coarse search
    for (let idx = minIdx; idx <= maxIdx; idx += stride) {
      const score = this._normalizedCorrelation(buffer, idx, templateIdx, corrLen, stride, templateEnergy);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }

    // Fine search around coarse peak
    if (stride > 1) {
      const fineMin = Math.max(minIdx, bestIdx - stride + 1);
      const fineMax = Math.min(maxIdx, bestIdx + stride - 1);
      let fullTemplateEnergy = 0;
      for (let i = 0; i < corrLen; i++) {
        const t = buffer[templateIdx + i];
        fullTemplateEnergy += t * t;
      }
      bestScore = -Infinity;
      for (let idx = fineMin; idx <= fineMax; idx++) {
        const score = this._normalizedCorrelation(buffer, idx, templateIdx, corrLen, 1, fullTemplateEnergy);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
    }

    return bestIdx;
  }

  /**
   * Overlap-add the chosen frame into `out` (writing `hopSize` samples at `outOffset`)
   * and store the second half as the overlap tail for the next frame.
   *
   * @param {Float32Array} buffer Input sample buffer
   * @param {number} frameIdx Start index of chosen frame in buffer
   * @param {Float32Array} out Output buffer
   * @param {number} outOffset Start index in output buffer
   */
  synthesizeHop(buffer, frameIdx, out, outOffset) {
    const hop = this.hopSize;
    const win = this.window;
    const tail = this._overlapTail;

    for (let i = 0; i < hop; i++) {
      out[outOffset + i] = tail[i] + buffer[frameIdx + i] * win[i];
    }
    for (let i = 0; i < hop; i++) {
      tail[i] = buffer[frameIdx + hop + i] * win[hop + i];
    }
  }

  _normalizedCorrelation(buffer, candIdx, templateIdx, length, step, templateEnergy) {
    let dot = 0;
    let candEnergy = 0;
    for (let i = 0; i < length; i += step) {
      const c = buffer[candIdx + i];
      const t = buffer[templateIdx + i];
      dot += c * t;
      candEnergy += c * c;
    }
    const denom = Math.sqrt(candEnergy * templateEnergy);
    return denom > 1e-12 ? dot / denom : -Infinity;
  }

  reset() {
    this._overlapTail.fill(0);
  }
}
