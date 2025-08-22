// /api/transcribe (Vercel Edge)
export const config = { runtime: 'edge' };

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',                // tighten to your domain if desired
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400'
};

export default async function handler(req) {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'content-type': 'application/json' }
    });
  }

  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: 'Missing OPENAI_API_KEY' }), {
        status: 500,
        headers: { ...corsHeaders, 'content-type': 'application/json' }
      });
    }

    // Read raw audio sent by the extension
    const buf = await req.arrayBuffer();
    const contentType = req.headers.get('content-type') || 'audio/webm';

    // Build multipart/form-data expected by OpenAI
    const form = new FormData();
    form.append('file', new Blob([buf], { type: contentType }), 'chunk.webm');
    form.append('model', 'whisper-1');              // adjust if you change models
    // Optional quality knobs:
    // form.append('language', 'en');
    // form.append('temperature', '0');

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form
    });

    // If OpenAI errors, surface full payload for debugging
    if (!r.ok) {
      const problemText = await r.text();
      return new Response(
        JSON.stringify({ error: 'OpenAI error', status: r.status, details: problemText }),
        { status: 502, headers: { ...corsHeaders, 'content-type': 'application/json' } }
      );
    }

    const data = await r.json();
    return new Response(JSON.stringify({ text: data.text || '' }), {
      status: 200,
      headers: { ...corsHeaders, 'content-type': 'application/json', 'cache-control': 'no-store' }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e) }), {
      status: 500,
      headers: { ...corsHeaders, 'content-type': 'application/json' }
    });
  }
}
