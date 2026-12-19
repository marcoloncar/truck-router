// Natural voice: Kokoro (https://huggingface.co/hexgrad/Kokoro-82M, Apache-2.0) run by kokoro-js,
// off the main thread so the map keeps moving smoothly while it speaks.
//   in:  {type:'load'}                          -> out: {type:'progress', loaded, total} ... {type:'ready'}
//   in:  {type:'speak', id, text, voice, pri}   -> out: {type:'audio', id, wav} (WAV bytes)
//        pri 0 = needed now, 1 = made ahead of time; lower goes first
//   in:  {type:'bump', id}                      -> a line made ahead is now needed: move it to the front
//   on failure                                  -> out: {type:'error', id?, message}
// One model download (kept by the browser) holds every voice; each voice adds ~0.5 MB.
// Uses the graphics chip (WebGPU, full-size model ~326 MB: the smaller ones give broken audio there;
// about 5x faster than speaking) when the browser offers it,
// otherwise the processor (~90 MB, slower than speaking speed on most phones).
import { KokoroTTS } from 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';

let tts = null, loading = null, busy = false, seq = 0, small = false;
const jobs = [];

async function gpuOk() {
  try { return !!(self.navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

async function load(small) {
  let last = 0;
  const progress_callback = p => {
    if (p.status !== 'progress' || !/\.onnx$/.test(p.file || '')) return;
    const now = Date.now();
    if (now - last > 250) { last = now; postMessage({ type: 'progress', loaded: p.loaded, total: p.total }); }
  };
  const id = 'onnx-community/Kokoro-82M-v1.0-ONNX';
  let device = 'wasm';
  if (!small && await gpuOk()) { // the full-size model is too big for an iPhone's browser
    try {
      tts = await KokoroTTS.from_pretrained(id, { dtype: 'fp32', device: 'webgpu', progress_callback });
      await tts.generate('Ready.', { voice: 'af_heart' }); // warm up: the first line is always slow
      device = 'webgpu';
    } catch (e) { tts = null; }
  }
  if (!tts) tts = await KokoroTTS.from_pretrained(id, { dtype: 'q8', device: 'wasm', progress_callback });
  postMessage({ type: 'ready', device });
}

// Make one line at a time, most urgent first.
function run() {
  if (busy || !jobs.length) return;
  jobs.sort((a, b) => a.pri - b.pri || a.seq - b.seq);
  const j = jobs.shift();
  busy = true;
  tts.generate(j.text, { voice: j.voice })
    .then(a => a.toBlob().arrayBuffer())
    .then(buf => postMessage({ type: 'audio', id: j.id, wav: buf }, [buf]),
          e => postMessage({ type: 'error', id: j.id, message: String(e && e.message || e) }))
    .finally(() => { busy = false; run(); });
}

onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      small = !!m.small;
      if (!loading) loading = load(small);
      await loading;
      if (tts) postMessage({ type: 'ready' });
    } else if (m.type === 'speak') {
      if (!loading) loading = load(small);
      await loading;
      jobs.push({ ...m, pri: m.pri ?? 0, seq: ++seq });
      run();
    } else if (m.type === 'bump') {
      const j = jobs.find(j => j.id === m.id);
      if (j) j.pri = 0;
    }
  } catch (e) {
    if (m.type === 'load') loading = null; // let a later attempt retry
    postMessage({ type: 'error', id: m.id, message: String(e && e.message || e) });
  }
};
