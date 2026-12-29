import { SpeechSlowdownEngine } from '../engine/speech-slowdown-engine.js';

/**
 * Extension point for connecting real calling apps (WebRTC remote tracks,
 * virtual audio devices, CoreAudio / WASAPI / VoIP audio callbacks) to the
 * SpeechSlowdownEngine.
 *
 * A calling-app integration subclasses or wraps this adapter and feeds incoming
 * far-end mono PCM frames into `onAudioFrame(input, output)` on the audio thread.
 */
export class CallStreamAdapter {
  /**
   * @param {object} [options] Passed directly to SpeechSlowdownEngine
   */
  constructor(options = {}) {
    this.engine = new SpeechSlowdownEngine(options);
  }

  /**
   * Process one far-end call audio frame in place.
   *
   * @param {Float32Array} inputFrame Incoming PCM samples from the remote caller
   * @param {Float32Array} outputFrame Buffer to fill with slowed-down PCM samples for playback
   */
  onAudioFrame(inputFrame, outputFrame) {
    this.engine.processInto(inputFrame, outputFrame);
  }

  setStretchFactor(stretchFactor) {
    this.engine.setStretchFactor(stretchFactor);
  }

  setMaxDelayMs(maxDelayMs) {
    this.engine.setMaxDelayMs(maxDelayMs);
  }

  getStatus() {
    return {
      delayMs: this.engine.getDelayMs(),
      maxDelayMs: this.engine.getMaxDelayMs(),
      effectiveStretch: this.engine.getEffectiveStretch(),
      isSpeech: this.engine.isSpeech(),
    };
  }

  reset() {
    this.engine.reset();
  }
}
