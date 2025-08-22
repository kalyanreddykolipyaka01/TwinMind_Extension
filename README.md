# TwinMind Transcriber

I built this as a working **Chrome MV3 extension** with:

-   Side panel UI + timer, status, VU meter\

-   **Tab audio capture** (with optional microphone mix)\

-   **Streaming** transcription (Deepgram WebSocket)\

-   **Chunked** transcription (backend → OpenAI Whisper)\

-   **Retries**, **offline queue** (IndexedDB), **export** (TXT/JSON)\

-   ## A clean, accessible UI

## 1) Install (Load Unpacked)

1. Go to `chrome://extensions` → enable **Developer mode**.\
2. Click **Load unpacked** and choose this folder.\
3. Pin the extension and click it to open the side panel.

------------------------------------------------------------------------

## 2) Configure

Open Chrome DevTools → **Application → Storage → Extension Storage**
or run this in the console on the side panel page:

``` js
await chrome.storage.local.set({ 
  DG_KEY: 'dg_xxx', 
  BACKEND_URL: 'https://<my-app>.vercel.app/api/transcribe' 
})
```

-   `DG_KEY` --- my **Deepgram** API key (for streaming). *(storing the
    key here is for demo only.)*\
-   `BACKEND_URL` --- my HTTPS endpoint for chunked transcription.

------------------------------------------------------------------------

## 3) Use

1.  Start playing audio in the active tab (e.g., YouTube).\
2.  In the side panel, Choose **Streaming (Deepgram)** or **Chunked
    (Backend → Whisper)**.\
3.  (Optional) Enable **Mic** to capture microphone too.\
4.  Click **Start**. and See the meter move and text appear.\
5.  Can **Pause/Resume/Stop** as needed; and **Copy/Export** the
    transcript.

------------------------------------------------------------------------

## 4) Backend (Chunked/Whisper)

Send 30s `audio/webm;opus` blobs to backend.

### Vercel (Edge Function)

`serverless/vercel/api/transcribe-whisper.js`:

``` js
export const config = { runtime: 'edge' };

export default async function handler(req) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    const projectId = process.env.OPENAI_PROJECT_ID;

    if (!apiKey || !projectId) {
      return new Response(JSON.stringify({ error: 'Missing env vars' }), { status: 500 });
    }

    const buf = await req.arrayBuffer();
    const form = new FormData();
    const file = new Blob([buf], { type: req.headers.get('content-type') || 'audio/webm' });
    form.append('file', file, 'chunk.webm');
    form.append('model', 'gpt-4o-mini-transcribe');

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'OpenAI-Project': projectId
      },
      body: form
    });

    if (!r.ok) {
      const t = await r.text();
      return new Response(JSON.stringify({ error: t }), { status: 502 });
    }

    const data = await r.json();
    return new Response(JSON.stringify({ text: data.text || '' }), {
      headers: { 'content-type': 'application/json' }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
}
```

------------------------------------------------------------------------

### Express (Local Dev)

`serverless/express/server.js`:

``` js
import express from 'express';
import dotenv from 'dotenv';
import fetch from 'node-fetch';
import multer from 'multer';

dotenv.config();
const upload = multer();
const app = express();

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_PROJECT = process.env.OPENAI_PROJECT_ID;

app.post('/api/transcribe', upload.single('file'), async (req, res) => {
  try {
    const form = new FormData();
    form.append('file', new Blob([req.file.buffer]), 'chunk.webm');
    form.append('model', 'gpt-4o-mini-transcribe');

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        'OpenAI-Project': OPENAI_PROJECT
      },
      body: form
    });

    const data = await r.json();
    res.json({ text: data.text || '' });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.listen(3000, () => console.log('http://localhost:3000'));
```

------------------------------------------------------------------------

## 5) Reliability & Offline

-   I use **retries** with exponential backoff for both streaming
    reconnection and chunk uploads.\
-   I keep an **offline queue**: failed uploads are stored in
    **IndexedDB** and replay automatically when network is back.

------------------------------------------------------------------------

## 6) Permissions & Architecture

-   MV3, Side Panel, Service Worker, `tabCapture`, optional
    `microphone`, `storage`.\
-   Streaming (Deepgram WebSocket) and Chunked (backend → Whisper).

------------------------------------------------------------------------

## 7) Known limitations

-   Keys must live in backend (`process.env`), not in extension.\
-   Whisper expects `audio/webm;opus`; I adjust backend if using PCM.\
-   Streaming mode sends 5s opus chunks; cadence may vary by provider.

------------------------------------------------------------------------

## 8) Demo

I recorded a **2--3 minute video** showing:\
- Start, live text, pause/resume, offline queue (toggle airplane mode),
export.\
- Multi-source with Mic on.

------------------------------------------------------------------------

## 9) Architecture Diagram (high-level)

    [Tab Audio] --               \--> [MediaRecorder → 5s chunks] --+--> [Deepgram WS] -> partial/final text -> UI
    [Mic Audio] --/                                   |
                                                      +--> [30s batch] -> [Backend (Whisper)] -> text -> UI
                                                         (Retries + Offline Queue via IndexedDB)