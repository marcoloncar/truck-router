// Natural voice: runs a Piper voice (https://github.com/rhasspy/piper) off the main thread,
// so the map keeps moving smoothly while it speaks.
//   in:  {type:'load', voice}            -> out: {type:'progress', loaded, total} ... {type:'ready', voice}
//   in:  {type:'speak', id, text}        -> out: {type:'audio', id, wav} (WAV bytes)
//   on failure                           -> out: {type:'error', id?, message}
// Voice files come from the official Piper voice collection and are kept in the browser's
// Cache Storage, so each voice downloads once.
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
const PHON = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const VOICES = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/';

importScripts(ORT + 'ort.wasm.min.js', 'piper_phonemize.js');
ort.env.wasm.wasmPaths = ORT;
ort.env.wasm.numThreads = 1;

let session = null, config = null, voice = null, loading = null, chain = Promise.resolve();

const url = v => VOICES + v + '/medium/en_US-' + v + '-medium.onnx';

async function cached(u, onProgress, sizeGuess) {
  const cache = await caches.open('piper-voices');
  const hit = await cache.match(u);
  if (hit) return hit.arrayBuffer();
  const r = await fetch(u);
  if (!r.ok) throw new Error('download failed (' + r.status + ')');
  const total = +r.headers.get('Content-Length') || sizeGuess || 0;
  const reader = r.body.getReader(), parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length;
    if (onProgress) onProgress(loaded, total);
  }
  const blob = new Blob(parts);
  await cache.put(u, new Response(blob));
  return blob.arrayBuffer();
}

async function load(v) {
  const cfg = JSON.parse(new TextDecoder().decode(await cached(url(v) + '.json')));
  let last = 0;
  const model = await cached(url(v), (loaded, total) => {
    const now = Date.now();
    if (now - last > 250) { last = now; postMessage({ type: 'progress', voice: v, loaded, total }); }
  }, 63.5e6);
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  config = cfg; voice = v;
  postMessage({ type: 'ready', voice: v });
}

// Text -> phoneme ids, using espeak-ng compiled to WebAssembly. Built once, reused for every line.
let phon = null, phonOut = null;
async function phonemize(text) {
  if (!phon) phon = createPiperPhonemize({
    print: d => phonOut && phonOut.resolve(JSON.parse(d).phoneme_ids),
    printErr: m => phonOut && phonOut.reject(new Error(m)),
    locateFile: f => f.endsWith('.wasm') ? PHON + '.wasm' : f.endsWith('.data') ? PHON + '.data' : f,
  });
  const m = await phon;
  return new Promise((resolve, reject) => {
    phonOut = { resolve, reject };
    m.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  });
}

function wav(pcm, rate) {
  const b = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const s = (o, t) => { for (let i = 0; i < t.length; i++) b.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); b.setUint32(4, 36 + pcm.length * 2, true); s(8, 'WAVEfmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true);
  s(36, 'data'); b.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  return b.buffer;
}

async function speak(text) {
  const ids = await phonemize(text);
  const inf = config.inference;
  const feeds = {
    input: new ort.Tensor('int64', ids, [1, ids.length]),
    input_lengths: new ort.Tensor('int64', [ids.length]),
    scales: new ort.Tensor('float32', [inf.noise_scale, inf.length_scale, inf.noise_w]),
  };
  if (Object.keys(config.speaker_id_map || {}).length) feeds.sid = new ort.Tensor('int64', [0]);
  const out = await session.run(feeds);
  return wav(out.output.data, config.audio.sample_rate);
}

onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      if (voice === m.voice && session) { postMessage({ type: 'ready', voice }); return; }
      session = null;
      loading = load(m.voice);
      await loading;
    } else if (m.type === 'speak') {
      await loading;
      if (!session) throw new Error('no voice loaded');
      const t = performance.now();
      const job = chain.then(() => speak(m.text)); // one line at a time
      chain = job.catch(() => {});
      const buf = await job;
      postMessage({ type: 'audio', id: m.id, wav: buf, ms: Math.round(performance.now() - t) }, [buf]);
    } else if (m.type === 'remove') {
      const cache = await caches.open('piper-voices');
      await cache.delete(url(m.voice)); await cache.delete(url(m.voice) + '.json');
    }
  } catch (e) {
    postMessage({ type: 'error', id: m.id, voice: m.voice, message: String(e && e.message || e) });
  }
};
