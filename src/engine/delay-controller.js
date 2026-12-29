/**
 * Delay budget controller for live speech slow-down.
 *
 * Decides the effective time-stretch factor for each frame:
 * - Stretches speech by targetStretch when well within the delay limit.
 * - Smoothly eases off stretching toward 1.0 as delay approaches maxDelayMs.
 * - Compresses pauses (effectiveStretch < 1.0) when behind live to win back time.
 */
export class DelayController {
  /**
   * @param {object} [options]
   * @param {number} [options.targetStretch=1.2] Desired speech stretch (>1 = slower, 1 = normal)
   * @param {number} [options.maxDelayMs=1000] Maximum allowed delay behind live in ms
   * @param {number} [options.minLatencyMs=45] Baseline framing/lookahead latency in ms
   * @param {number} [options.easeStartRatio=0.7] Fraction of delay budget where easing begins
   * @param {number} [options.pauseCompressionStretch=0.25] Stretch factor during pauses when catching up (0.25 = 4x faster)
   */
  constructor({
    targetStretch = 1.2,
    maxDelayMs = 1000,
    minLatencyMs = 45,
    easeStartRatio = 0.7,
    pauseCompressionStretch = 0.25,
  } = {}) {
    this.targetStretch = Math.max(1.0, targetStretch);
    this.maxDelayMs = Math.max(minLatencyMs + 50, maxDelayMs);
    this.minLatencyMs = minLatencyMs;
    this.easeStartRatio = easeStartRatio;
    this.pauseCompressionStretch = Math.max(0.1, Math.min(1.0, pauseCompressionStretch));
  }

  setTargetStretch(stretch) {
    this.targetStretch = Math.max(1.0, stretch);
  }

  setMaxDelayMs(maxDelayMs) {
    this.maxDelayMs = Math.max(this.minLatencyMs + 50, maxDelayMs);
  }

  /**
   * Compute the effective stretch factor for the next hop.
   *
   * @param {number} currentDelayMs Current delay behind live in ms
   * @param {'speech' | 'hangover' | 'pause'} frameState Classification of the current frame
   * @returns {number} Effective stretch factor (>1 slower, 1 normal, <1 faster/catch-up)
   */
  computeEffectiveStretch(currentDelayMs, frameState) {
    // Leave a small safety margin (25 ms) below maxDelayMs for hop quantization
    const hardCapMs = Math.max(this.minLatencyMs + 20, this.maxDelayMs - 25);
    const budgetMs = Math.max(1, hardCapMs - this.minLatencyMs);
    const easeStartMs = this.minLatencyMs + budgetMs * this.easeStartRatio;

    if (frameState === 'pause') {
      // Shorten pauses only when we actually have delay to win back
      if (currentDelayMs > this.minLatencyMs + 5) {
        return this.pauseCompressionStretch;
      }
      return 1.0;
    }

    if (frameState === 'hangover') {
      // Keep quiet word endings at normal speed instead of stretching or chopping them
      return currentDelayMs >= this.maxDelayMs - 5 ? 0.85 : 1.0;
    }

    // Spoken audio
    if (this.targetStretch <= 1.0) {
      if (currentDelayMs > hardCapMs) {
        return 0.85;
      }
      return 1.0;
    }

    if (currentDelayMs <= easeStartMs) {
      return this.targetStretch;
    }

    if (currentDelayMs < hardCapMs) {
      const progress = (currentDelayMs - easeStartMs) / (hardCapMs - easeStartMs);
      return 1.0 + (this.targetStretch - 1.0) * (1 - progress);
    }

    if (currentDelayMs < this.maxDelayMs - 5) {
      return 1.0;
    }

    // Safety catch-up if maxDelayMs was lowered dynamically while buffered
    return 0.85;
  }
}
