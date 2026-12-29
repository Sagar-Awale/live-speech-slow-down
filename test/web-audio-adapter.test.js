import test from 'node:test';
import assert from 'node:assert/strict';
import { WebAudioAdapter } from '../src/adapters/web-audio-adapter.js';

/** Stand-ins for the few browser audio features the adapter uses. */
function fakeBrowser() {
  const playing = new Set();
  const track = { live: true, stop: () => (track.live = false) };
  let answerPermission;
  const node = () => ({ connect() {}, disconnect() {} });

  globalThis.AudioContext = class {
    state = 'running';
    audioWorklet = { addModule: async () => {} };
    decodeAudioData = async (data) => data;
    createMediaStreamSource = node;
    createBufferSource() {
      const source = {
        ...node(),
        start: () => playing.add(source),
        stop: () => playing.delete(source),
      };
      return source;
    }
  };
  globalThis.AudioWorkletNode = class {
    port = { postMessage() {} };
    connect() {}
  };
  const getUserMedia = () =>
    new Promise((resolve) => {
      answerPermission = () => resolve({ getTracks: () => [track] });
    });
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia } },
    configurable: true,
  });
  return { playing, track, allowMicrophone: () => answerPermission() };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('two quick starts play once, and stop ends it', async () => {
  const { playing } = fakeBrowser();
  const adapter = new WebAudioAdapter();
  await Promise.all([
    adapter.playArrayBuffer(new ArrayBuffer(8)),
    adapter.playArrayBuffer(new ArrayBuffer(8)),
  ]);
  assert.equal(playing.size, 1);
  adapter.stop();
  assert.equal(playing.size, 0);
});

test('the microphone does not stay on when stop comes before the permission', async () => {
  const { track, allowMicrophone } = fakeBrowser();
  const adapter = new WebAudioAdapter();
  const starting = adapter.startMicrophone();
  await settle();
  adapter.stop();
  allowMicrophone();
  await starting;
  assert.equal(track.live, false);
});

test('the microphone stays on until stop', async () => {
  const { track, allowMicrophone } = fakeBrowser();
  const adapter = new WebAudioAdapter();
  const starting = adapter.startMicrophone();
  await settle();
  allowMicrophone();
  await starting;
  assert.equal(track.live, true);
  adapter.stop();
  assert.equal(track.live, false);
});
