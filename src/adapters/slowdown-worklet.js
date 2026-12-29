import { SpeechSlowdownEngine } from '../engine/speech-slowdown-engine.js';

/**
 * Web Audio AudioWorkletProcessor that runs SpeechSlowdownEngine on the
 * real-time audio rendering thread.
 */
class SlowdownWorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options?.processorOptions || {};
    this._engine = new SpeechSlowdownEngine({
      sampleRate,
      stretchFactor: opts.stretchFactor ?? 1.2,
      maxDelayMs: opts.maxDelayMs ?? 1000,
    });

    this._samplesSinceReport = 0;
    this._reportIntervalSamples = Math.round(sampleRate / 20); // ~20 Hz UI updates

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'setStretch') {
        this._engine.setStretchFactor(msg.value);
      } else if (msg.type === 'setMaxDelayMs') {
        this._engine.setMaxDelayMs(msg.value);
      } else if (msg.type === 'reset') {
        this._engine.reset();
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) {
      return true;
    }

    const outLeft = output[0];
    const inLeft = input && input.length > 0 ? input[0] : null;

    if (inLeft && inLeft.length === outLeft.length) {
      this._engine.processInto(inLeft, outLeft);
    } else {
      // Feed silence when source has finished so remaining buffered speech drains cleanly
      const silence = new Float32Array(outLeft.length);
      this._engine.processInto(silence, outLeft);
    }

    // Mirror mono output to any additional output channels (e.g. stereo right)
    for (let ch = 1; ch < output.length; ch++) {
      output[ch].set(outLeft);
    }

    this._samplesSinceReport += outLeft.length;
    if (this._samplesSinceReport >= this._reportIntervalSamples) {
      this._samplesSinceReport = 0;
      this.port.postMessage({
        delayMs: this._engine.getDelayMs(),
        maxDelayMs: this._engine.getMaxDelayMs(),
        effectiveStretch: this._engine.getEffectiveStretch(),
        isSpeech: this._engine.isSpeech(),
      });
    }

    return true;
  }
}

registerProcessor('slowdown-worklet-processor', SlowdownWorkletProcessor);
