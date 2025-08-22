export const config = { runtime: 'edge' };

export default async function handler(req) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return new Response(JSON.stringify({ error: 'Missing OPENAI_API_KEY' }), { status: 500 });

    const buf = await req.arrayBuffer();
    const form = new FormData();
    const file = new Blob([buf], { type: req.headers.get('content-type') || 'audio/webm' });
    form.append('file', file, 'chunk.webm');
    form.append('model', 'whisper-1');

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form
    });
    if (!r.ok) {
      const t = await r.text();
      return new Response(JSON.stringify({ error: t }), { status: 502 });
    }
    const data = await r.json();
    return new Response(JSON.stringify({ text: data.text || '' }), { headers: { 'content-type': 'application/json' } });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
}
