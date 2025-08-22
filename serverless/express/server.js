// server.js  (ESM)
import express from 'express';

const app = express();

// --- Friendly root + healthz (optional but nice) ---
app.get('/', (_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.type('text/plain').send('Whisper backend OK. Try GET /healthz or POST /api/transcribe');
});

app.get('/healthz', (_req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({ ok: true });
});

// --- CORS preflight for fetch() multipart ---
app.options('/api/transcribe', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.sendStatus(204);
});

// --- Accept raw audio from the extension ---
app.use('/api/transcribe', express.raw({
  type: ['audio/webm', 'audio/webm;codecs=opus', 'application/octet-stream'],
  limit: '100mb'
}));

app.post('/api/transcribe', async (req, res) => {
  try {
    // Basic sanity logs
    const contentType = req.headers['content-type'] || 'audio/webm';
    const size = Buffer.isBuffer(req.body) ? req.body.length : 0;
    console.log('[REQ]', { contentType, size });

    const apiKey = process.env.OPENAI_API_KEY;
    const project = process.env.OPENAI_PROJECT || '';      // optional: for sk-proj-* keys
    const organization = process.env.OPENAI_ORG || '';     // optional

    if (!apiKey) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(500).json({ error: 'Missing OPENAI_API_KEY' });
    }
    if (!size) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(400).json({ error: 'Empty audio body' });
    }

    // Build multipart/form-data for Whisper
    const form = new FormData();
    form.append('file', new Blob([req.body], { type: contentType }), 'chunk.webm');
    form.append('model', 'whisper-1');
    // If you know the language, uncomment for better accuracy:
    // form.append('language', 'en');

    const headers = { Authorization: `Bearer ${apiKey}` };
    if (project) headers['OpenAI-Project'] = project;
    if (organization) headers['OpenAI-Organization'] = organization;

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers,
      body: form
    });

    const bodyText = await r.text();
    if (!r.ok) {
      console.error('[OPENAI_ERROR]', r.status, bodyText);
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(502).json({
        upstream: r.status,
        details: bodyText.slice(0, 1000)
      });
    }

    const data = JSON.parse(bodyText);
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.json({ text: data.text || '' });
  } catch (e) {
    console.error('[SERVER_ERR]', e);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(500).json({ error: String(e) });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  const k = process.env.OPENAI_API_KEY || '';
  console.log(`Whisper server on http://localhost:${port}  (key: ${k ? k.slice(0, 7) + '…' : 'MISSING'})`);
});
