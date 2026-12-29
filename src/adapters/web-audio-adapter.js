function stopTracks(stream) {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

/**
 * Browser Web Audio adapter for the demo page.
 *
 * Connects either an audio file (sample or user-selected) or the microphone
 * through the SpeechSlowdownEngine AudioWorklet to the speakers.
 */
export class WebAudioAdapter {
  /**
   * @param {object} [options]
   * @param {number} [options.stretchFactor=1.2]
   * @param {number} [options.maxDelayMs=1000]
   * @param {(status: {delayMs: number, maxDelayMs: number, effectiveStretch: number, isSpeech: boolean}) => void} [options.onStatus]
   * @param {() => void} [options.onEnded]
   */
  constructor({
    stretchFactor = 1.2,
    maxDelayMs = 1000,
    onStatus = () => {},
    onEnded = () => {},
  } = {}) {
    this._stretchFactor = stretchFactor;
    this._maxDelayMs = maxDelayMs;
    this._onStatus = onStatus;
    this._onEnded = onEnded;

    this._ctx = null;
    this._workletNode = null;
    this._sourceNode = null;
    this._micStream = null;
    this._drainTimer = null;
    this._setup = null;
    this._session = 0; // Goes up with every stop, so a late start can tell it is out of date
  }

  async _createContext() {
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule('/src/adapters/slowdown-worklet.js');
    this._workletNode = new AudioWorkletNode(ctx, 'slowdown-worklet-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: {
        stretchFactor: this._stretchFactor,
        maxDelayMs: this._maxDelayMs,
      },
    });
    this._workletNode.port.onmessage = (event) => {
      this._onStatus(event.data);
    };
    this._workletNode.connect(ctx.destination);
    this._ctx = ctx;
  }

  async _ensureContext() {
    // One shared setup, so two quick clicks don't use it half finished
    this._setup ??= this._createContext().catch((err) => {
      this._setup = null;
      throw err;
    });
    await this._setup;
    if (this._ctx.state === 'suspended') {
      await this._ctx.resume();
    }
  }

  /**
   * Stops what is playing, then loads and begins something new. Loading can take
   * a while (a large file, the microphone permission). If the user presses Stop or
   * starts something else in the meantime, the late result is thrown away.
   */
  async _start(load, begin, discard = () => {}) {
    this.stop();
    const session = this._session;
    let loaded;
    try {
      await this._ensureContext();
      loaded = await load();
    } catch (err) {
      if (session === this._session) throw err;
      return;
    }
    if (session !== this._session) {
      discard(loaded);
      return;
    }
    this._workletNode.port.postMessage({ type: 'reset' });
    begin(loaded);
  }

  playArrayBuffer(arrayBuffer) {
    return this._start(
      () => this._ctx.decodeAudioData(arrayBuffer.slice(0)),
      (audioBuffer) => this._playBuffer(audioBuffer)
    );
  }

  _playBuffer(audioBuffer) {
    const source = this._ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this._workletNode);
    source.onended = () => {
      // Allow up to maxDelayMs of buffered tail audio to drain cleanly
      if (this._sourceNode === source) {
        this._sourceNode = null;
        this._drainTimer = setTimeout(() => {
          this._onEnded();
        }, this._maxDelayMs + 100);
      }
    };

    this._sourceNode = source;
    source.start();
  }

  startMicrophone() {
    return this._start(
      () =>
        navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        }),
      (stream) => {
        this._micStream = stream;
        this._sourceNode = this._ctx.createMediaStreamSource(stream);
        this._sourceNode.connect(this._workletNode);
      },
      stopTracks // Never leave the microphone on after Stop
    );
  }

  setStretchFactor(value) {
    this._stretchFactor = value;
    if (this._workletNode) {
      this._workletNode.port.postMessage({ type: 'setStretch', value });
    }
  }

  stop() {
    this._session += 1;
    if (this._drainTimer) {
      clearTimeout(this._drainTimer);
      this._drainTimer = null;
    }
    if (this._sourceNode) {
      try {
        if (typeof this._sourceNode.stop === 'function') {
          this._sourceNode.onended = null;
          this._sourceNode.stop();
        }
      } catch {
        // Already stopped
      }
      try {
        this._sourceNode.disconnect();
      } catch {
        // Already disconnected
      }
      this._sourceNode = null;
    }
    if (this._micStream) {
      stopTracks(this._micStream);
      this._micStream = null;
    }
    if (this._workletNode) {
      this._workletNode.port.postMessage({ type: 'reset' });
    }
  }
}
