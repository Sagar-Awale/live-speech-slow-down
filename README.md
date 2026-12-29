# Live speech slow-down

**Problem:** Fast speech on calls is hard to follow for many older people, people with hearing loss and people listening in a second language.

**Solution:** An app stretches the speech slightly and shortens the pauses, so the other person sounds slower without the call falling behind.

## How to run it

Requires Node.js (v18 or newer) and a modern browser. No dependencies to install.

### Run the tests

```bash
npm test
```

### Run the demo

```bash
npm run demo
```

Then open [http://127.0.0.1:3000](http://127.0.0.1:3000) in your browser:

1. Click **Play sample** (or choose any local audio file, or click **Use microphone** with headphones).
2. Adjust the **Speech slow-down** slider to hear slower speech at the same pitch.
3. Watch **Current delay behind live** stay within the 1000 ms limit.

### Project layout

- `src/engine/` — Pure streaming audio engine (WSOLA time-stretcher, pause detector, delay limit controller).
- `src/adapters/` — Browser Web Audio adapter (`AudioWorklet`) and `CallStreamAdapter` extension point for future calling-app integrations.
- `demo/` — Minimal local demo page, static server, and sample recording.
- `test/` — Automated tests with generated audio.
