import { DeepgramStreaming, ChunkedBackend } from './stt-providers.js';
import { queueAdd, queueAll, queueDelete } from './idb-queue.js';

let mediaStream = null;
let micStream = null;
let mixedStream = null;
let mediaRecorder = null;
let audioCtx = null;
let analyser = null;
let rafId = null;
let startTime = 0;
let timerInterval = null;
let paused = false;
let provider = null;
let modeEl, micEl;
let monitorSource = null; // 🔊 NEW: playback monitor node

const el = (id) => document.getElementById(id);
const log = (payload) => chrome.runtime.sendMessage({ type: 'log', payload });

const startBtn = el('start-btn');
const stopBtn = el('stop-btn');
const pauseBtn = el('pause-btn');
const resumeBtn = el('resume-btn');
const recordingIndicator = el('recording-indicator');
const statusText = el('status-text');
const connEl = el('conn');
const timerEl = el('timer');
const transcriptBox = el('transcript');
const copyBtn = el('copy-btn');
const exportTxtBtn = el('export-txt-btn');
const exportJsonBtn = el('export-json-btn');
const meterCanvas = /** @type {HTMLCanvasElement} */ (document.getElementById('vu-meter'));
const mctx = meterCanvas.getContext('2d');
modeEl = el('mode');
micEl = el('mic');
const micLabel = el('mic-label');

function setStatus(text) { statusText.textContent = text; }
function setRecording(isRecording) { isRecording ? recordingIndicator.classList.add('recording') : recordingIndicator.classList.remove('recording'); }
function updateConn() { connEl.textContent = navigator.onLine ? 'online' : 'offline'; }
window.addEventListener('online', async () => { updateConn(); await replayQueue(); });
window.addEventListener('offline', updateConn);
updateConn();

function formatTime(ms) {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function startTimer() {
  startTime = Date.now();
  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    const elapsed = paused ? 0 : (Date.now() - startTime);
    timerEl.textContent = formatTime(elapsed);
  }, 250);
}
function stopTimer() { clearInterval(timerInterval); timerInterval = null; }

/* -------------------------- Tab & mic capture -------------------------- */

async function captureTabAudio() {
  return await new Promise((resolve, reject) => {
    try {
      chrome.tabCapture.capture({ audio: true, video: false }, (stream) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!stream) {
          reject(new Error('No stream returned from tabCapture.capture'));
          return;
        }
        resolve(stream);
      });
    } catch (e) { reject(e); }
  });
}

async function captureMic() {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    appendTranscript('Microphone not available or permission denied.');
    return null;
  }
}

function mixStreams(ctx, streams) {
  const dest = ctx.createMediaStreamDestination();
  streams.filter(Boolean).forEach(s => {
    const src = ctx.createMediaStreamSource(s);
    src.connect(dest);
  });
  return dest.stream;
}

/* -------------------------- Meter & transcript UI -------------------------- */

function setupAnalyser(ctx, stream) {
  const source = ctx.createMediaStreamSource(stream);
  analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  drawMeter();
}

function drawMeter() {
  const { width, height } = meterCanvas;
  const data = new Uint8Array(analyser.fftSize);
  function frame() {
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / data.length);
    const level = Math.min(1, rms * 3);
    mctx.clearRect(0, 0, width, height);
    mctx.fillStyle = '#111827';
    mctx.fillRect(0, 0, width, height);
    mctx.fillStyle = '#60a5fa';
    mctx.fillRect(0, 0, width * level, height);
    rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);
}

function appendTranscript(text, isPartial = false) {
  const p = document.createElement('div');
  const ts = new Date().toLocaleTimeString();
  p.textContent = `[${ts}] ${text}`;
  if (isPartial) { p.style.opacity = '0.7'; }
  transcriptBox.appendChild(p);
  transcriptBox.scrollTop = transcriptBox.scrollHeight;
  return p;
}

function replaceNodeText(node, text) {
  if (!node) return;
  const ts = new Date().toLocaleTimeString();
  node.textContent = `[${ts}] ${text}`;
}

function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

copyBtn.addEventListener('click', async () => {
  const text = Array.from(transcriptBox.children).map(n => n.textContent).join('\n');
  await navigator.clipboard.writeText(text);
  setStatus('Transcript copied');
});
exportTxtBtn.addEventListener('click', () => {
  const text = Array.from(transcriptBox.children).map(n => n.textContent).join('\n');
  download('transcript.txt', new Blob([text], { type: 'text/plain' }));
});
exportJsonBtn.addEventListener('click', () => {
  const entries = Array.from(transcriptBox.children).map(n => ({ line: n.textContent }));
  download('transcript.json', new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' }));
});

/* -------------------------- Capturable-page & double-start guards -------------------------- */

function isCapturableUrl(url = '') {
  const blocked = ['chrome://', 'chrome-extension://', 'edge://', 'about:'];
  const isWebStore = /(^|\/\/)chromewebstore\.google\.com/i.test(url);
  return !blocked.some(p => url.startsWith(p)) && !isWebStore;
}

async function ensureCapturableOrExplain() {
  const tab = await getActiveTab();
  if (!tab || !tab.url) {
    appendTranscript('No active tab detected. Focus the page you want to capture.');
    return false;
  }
  if (!isCapturableUrl(tab.url)) {
    appendTranscript('This page cannot be captured. Switch to a normal site (https://...) and click the extension icon on that tab.');
    return false;
  }
  return true;
}

async function hasActiveTabCapture() {
  return await new Promise(resolve => {
    chrome.tabCapture.getCapturedTabs((infos) => {
      resolve(infos && infos.some(i => i.status === 'active'));
    });
  });
}

/* ---------------- Sidepanel bootstrap ---------------- */

let CURRENT_TAB_ID = null;

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.cmd === 'set-current-tab' && Number.isInteger(msg.tabId)) {
    CURRENT_TAB_ID = msg.tabId;
    console.log('[Sidepanel] Bound to tab', CURRENT_TAB_ID);
  }
});

/* -------------------------- Active tab helper -------------------------- */
async function getActiveTab() {
  if (CURRENT_TAB_ID != null) {
    try {
      return await chrome.tabs.get(CURRENT_TAB_ID);
    } catch (e) {
      console.warn('Tab no longer exists');
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}


/* -------------------------- Start / Pause / Resume / Stop -------------------------- */

let lastPartialNode = null;

async function startCapture() {
  if (!(await ensureCapturableOrExplain())) return;

  // Already in our own recording session?
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    appendTranscript('Already capturing. Stop before starting again.');
    return;
  }
  // Chrome thinks some capture is still running
  if (await hasActiveTabCapture()) {
    appendTranscript('A tab capture is already active. Stop the previous capture (or reload the tab) and try again.');
    return;
  }

  try {
    setStatus('Requesting audio…');
    const tabStream = await captureTabAudio();
    micLabel.textContent = micEl.checked ? '+ microphone' : '';
    if (micEl.checked) {
      micStream = await captureMic();
    }

    // Setup audio context + analyser for meter
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    mixedStream = micStream ? mixStreams(audioCtx, [tabStream, micStream]) : tabStream;
    setupAnalyser(audioCtx, mixedStream);

  // 🔊 Route captured TAB audio back to speakers so you can hear it during capture.
  // We only monitor the tab stream (not the mic) to avoid feedback.
  try {
    monitorSource = audioCtx.createMediaStreamSource(tabStream);
    monitorSource.connect(audioCtx.destination);
    // Some browsers require a resume after user gesture; capture start counts as a gesture.
    await audioCtx.resume();
  } catch (e) {
    console.warn('[Sidepanel] Monitor setup failed:', e);
  }


    // Setup MediaRecorder; opus webm for both streaming and chunked
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const bitRate = 128000;
    mediaRecorder = new MediaRecorder(mixedStream, { mimeType, bitsPerSecond: bitRate });

    // --- Wire the provider (safe) ---
    const currentMode = modeEl.value; // 'stream' or 'chunk'
    provider = null;

    if (currentMode === 'stream') {
      const DG_KEY = (await chrome.storage.local.get('DG_KEY'))?.DG_KEY || '';
      if (!DG_KEY) {
        appendTranscript('Deepgram key missing; starting in chunked mode.', true);
        modeEl.value = 'chunk';
      } else {
        provider = new DeepgramStreaming({
          apiKey: DG_KEY,
          onPartial: (txt) => {
            if (!txt.trim()) return;
            if (!lastPartialNode) lastPartialNode = appendTranscript('[…]', true);
            replaceNodeText(lastPartialNode, txt);
          },
          onFinal: (txt) => {
            if (lastPartialNode) { replaceNodeText(lastPartialNode, txt); lastPartialNode = null; }
            else appendTranscript(txt);
          },
          onError: (e) => appendTranscript('Deepgram error: ' + (e?.message || e), true),
        });
        await provider.open(); // open the socket up-front
      }
    }
    if (!provider || modeEl.value === 'chunk') {
      const endpoint = (await chrome.storage.local.get('BACKEND_URL'))?.BACKEND_URL || '';
      if (!endpoint) {
        appendTranscript('Missing BACKEND_URL for chunked mode. Set it via chrome.storage.local.', true);
      }
      provider = new ChunkedBackend({
        endpoint,
        onText: (text) => appendTranscript(text),
        onError: (e) => appendTranscript('Chunked error: ' + (e?.message || e), true),
      });
    }

    // Chunk cadence: ~1s for streaming; accumulate to 30s for chunked
    let chunkAcc = [];
    let chunkAccDurMs = 0;
    const CHUNK_MS = (modeEl.value === 'stream') ? 1000 : 5000;
    const BATCH_MS = 30000;

    mediaRecorder.ondataavailable = async (e) => {
      if (!e.data || e.data.size === 0) return;
      // If recording stopped between ticks, ignore late chunks
      if (!mediaRecorder || mediaRecorder.state === 'inactive') return;

      if (modeEl.value === 'stream') {
        // Defensive: provider may be null if stream didn’t init
        if (!provider || typeof provider.sendChunk !== 'function') {
          appendTranscript('Stream provider unavailable, switching to chunked.', true);
          modeEl.value = 'chunk';
          // instantiate chunked provider immediately
          const endpoint = (await chrome.storage.local.get('BACKEND_URL'))?.BACKEND_URL || '';
          provider = new ChunkedBackend({
            endpoint,
            onText: (text) => appendTranscript(text),
            onError: (e) => appendTranscript('Chunked error: ' + (e?.message || e), true),
          });
        } else {
          // Retry a few times before giving up on streaming
          let ok = false;
          for (let i = 0; i < 3; i++) {
            try {
              ok = await provider.sendChunk(e.data);
            } catch { ok = false; }
            if (ok) break;
            appendTranscript('Streaming hiccup… retrying', true);
            await new Promise(r => setTimeout(r, 300)); // short backoff
          }
          if (!ok) {
            appendTranscript('Stream unstable, falling back to chunked.', true);
            modeEl.value = 'chunk';
            // swap to chunked provider now
            const endpoint = (await chrome.storage.local.get('BACKEND_URL'))?.BACKEND_URL || '';
            provider = new ChunkedBackend({
              endpoint,
              onText: (text) => appendTranscript(text),
              onError: (e) => appendTranscript('Chunked error: ' + (e?.message || e), true),
            });
          }
        }
      }

      if (modeEl.value === 'chunk') {
        // Accumulate 30s chunks for backend
        chunkAcc.push(e.data);
        chunkAccDurMs += CHUNK_MS;
        if (chunkAccDurMs >= BATCH_MS) {
          const big = new Blob(chunkAcc, { type: e.data.type });
          chunkAcc = []; chunkAccDurMs = 0;
          if (!navigator.onLine) {
            await queueAdd({ ts: Date.now(), type: big.type, payload: await big.arrayBuffer() });
            appendTranscript('[queued offline chunk]', true);
          } else {
            try {
              await provider.transcribeBlob(big, { ts: Date.now() });
            } catch (err) {
              appendTranscript('Chunked send failed: ' + (err?.message || err), true);
            }
          }
        } else {
          appendTranscript('[chunk ready]', true);
        }
      }
    };

    mediaRecorder.onstop = () => log('MediaRecorder stopped');
    mediaRecorder.start(CHUNK_MS);

    setStatus('Recording');
    setRecording(true);
    startTimer();
    startBtn.disabled = true;
    pauseBtn.disabled = false;
    stopBtn.disabled = false;
    copyBtn.disabled = false;
    exportTxtBtn.disabled = false;
    exportJsonBtn.disabled = false;
  } catch (err) {
    console.error(err);
    setStatus('Error starting capture');
    appendTranscript('Error: ' + (err?.message || err));
    // If something failed mid-start, make sure button can be used again
    startBtn.disabled = false;
  }
}


function pauseCapture() {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.pause();
    paused = true;
    setStatus('Paused');
  }
  pauseBtn.disabled = true; resumeBtn.disabled = false;
}

function resumeCapture() {
  if (mediaRecorder && mediaRecorder.state === 'paused') {
    mediaRecorder.resume();
    paused = false;
    setStatus('Recording');
  }
  pauseBtn.disabled = false; resumeBtn.disabled = true;
}

function stopCapture() {
  try {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  } catch {}
  try { monitorSource?.disconnect(); monitorSource = null; } catch {} 
  try { mixedStream?.getTracks().forEach(t => t.stop()); } catch {}
  try { micStream?.getTracks().forEach(t => t.stop()); } catch {}
  try { mediaStream?.getTracks().forEach(t => t.stop()); } catch {}
  try { audioCtx?.close(); } catch {}
  mixedStream = micStream = mediaStream = null;

  cancelAnimationFrame(rafId);
  setRecording(false);
  setStatus('Stopped');
  stopTimer();
  startBtn.disabled = false;
  pauseBtn.disabled = true;
  resumeBtn.disabled = true;
  stopBtn.disabled = true;
  provider?.close?.();
  provider = null;
  lastPartialNode = null;
}

/* -------------------------- Offline replay -------------------------- */

async function replayQueue() {
  if (!navigator.onLine) return;
  const endpoint = (await chrome.storage.local.get('BACKEND_URL'))?.BACKEND_URL || '';
  if (!endpoint) return;
  const items = await queueAll();
  for (const item of items) {
    try {
      const blob = new Blob([item.payload], { type: item.type || 'audio/webm' });
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': blob.type }, body: await blob.arrayBuffer() });
      if (res.ok) {
        await queueDelete(item.id);
        const data = await res.json();
        appendTranscript(data?.text || '[replayed chunk ok]');
      } else {
        appendTranscript('[replay failed: ' + res.status + ']', true);
      }
    } catch (e) {
      appendTranscript('[replay error]', true);
    }
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.cmd === 'tm-start-from-context-menu') {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') {
      startCapture();
    }
  }
});


/* -------------------------- Button wiring -------------------------- */

startBtn.addEventListener('click', async () => {
  // Prevent double starts via rapid clicks
  if (startBtn.disabled) return;
  startBtn.disabled = true;
  try { await startCapture(); }
  finally {
    // If we didn’t actually start, re-enable
    if (!mediaRecorder || mediaRecorder.state === 'inactive') startBtn.disabled = false;
  }
});
pauseBtn.addEventListener('click', pauseCapture);
resumeBtn.addEventListener('click', resumeCapture);
stopBtn.addEventListener('click', stopCapture);
