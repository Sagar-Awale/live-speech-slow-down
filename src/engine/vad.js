/**
 * Simple energy-based Voice Activity Detector (VAD) with hangover.
 *
 * Classifies each analysis frame as speech or pause (silence) so the engine
 * can stretch spoken parts and shorten pauses to win back delay.
 */
export class VoiceActivityDetector {
  /**
   * @param {object} [options]
   * @param {number} [options.sampleRate=48000]
   * @param {number} [options.silenceThreshold=0.012] RMS amplitude threshold (~ -38 dBFS)
   * @param {number} [options.hangoverMs=80] Keep treating audio as speech briefly after energy drops
   */
  constructor({
    sampleRate = 48000,
    silenceThreshold = 0.012,
    hangoverMs = 80,
  } = {}) {
    this.sampleRate = sampleRate;
    this.silenceThreshold = silenceThreshold;
    this.hangoverSamples = Math.round((hangoverMs / 1000) * sampleRate);
    this._hangoverRemaining = 0;
  }

  /**
   * Classify a frame of samples as:
   * - 'speech': active voice above threshold (stretch)
   * - 'hangover': brief quiet tail after speech (keep at 1.0x so word endings stay natural)
   * - 'pause': confirmed silence (shorten when behind live)
   *
   * @param {Float32Array} buffer
   * @param {number} offset Start index in buffer
   * @param {number} length Number of samples to inspect
   * @param {number} [stepSamples=length] Nominal hop size for hangover countdown
   * @returns {'speech' | 'hangover' | 'pause'}
   */
  classify(buffer, offset, length, stepSamples = length) {
    let sumSq = 0;
    const end = Math.min(buffer.length, offset + length);
    const count = end - offset;
    if (count <= 0) {
      return 'pause';
    }

    for (let i = offset; i < end; i++) {
      const s = buffer[i];
      sumSq += s * s;
    }

    const rms = Math.sqrt(sumSq / count);
    if (rms >= this.silenceThreshold) {
      this._hangoverRemaining = this.hangoverSamples;
      return 'speech';
    }

    if (this._hangoverRemaining > 0) {
      this._hangoverRemaining = Math.max(0, this._hangoverRemaining - stepSamples);
      return 'hangover';
    }

    return 'pause';
  }

  reset() {
    this._hangoverRemaining = 0;
  }
}
