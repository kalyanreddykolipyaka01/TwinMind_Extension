// Provider interfaces for Streaming and Chunked transcription.

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export class DeepgramStreaming {
  // Containerized MediaRecorder (WebM/Opus) → let Deepgram autodetect container.
  constructor({
    socketUrl = 'wss://api.deepgram.com/v1/listen?model=nova-2',
    apiKey,
    onPartial,
    onFinal,
    onError,
    maxRetries = 3
  }) {
    this.socketUrl = socketUrl;
    this.apiKey = apiKey;
    this.onPartial = onPartial;
    this.onFinal = onFinal;
    this.onError = onError;
    this.maxRetries = maxRetries;
    this.ws = null;
    this.closed = true;
    this.retries = 0;
  }

  async open() {
    this.closed = false;
    await this._connect();
  }

  async _connect() {
    try {
      this.ws = new WebSocket(this.socketUrl, ['token', this.apiKey]);
      this.ws.binaryType = 'arraybuffer';
    } catch (e) {
      this._handleError(e);
      return;
    }

    this.ws.addEventListener('open', () => {
      this.retries = 0;
    });

    this.ws.addEventListener('message', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        const alt = data?.channel?.alternatives?.[0];
        const transcript = alt?.transcript || data?.transcript || '';
        if (!transcript) return;
        if (data?.is_final || data?.type === 'final') this.onFinal?.(transcript);
        else this.onPartial?.(transcript);
      } catch {
        // ignore non-JSON frames
      }
    });

    // Diagnostics: surface close code & reason
    this.ws.addEventListener('close', (evt) => {
      if (this.closed) return;
      const reason = `${evt.code ?? ''} ${evt.reason ?? ''}`.trim();
      this._handleError(new Error('socket closed' + (reason ? ` (${reason})` : '')));
    });

    this.ws.addEventListener('error', (e) => {
      this._handleError(e);
    });
  }

  async _handleError(err) {
    this.onError?.(err);
    if (this.closed) return;
    if (this.retries >= this.maxRetries) return;
    const backoff = Math.min(1000 * Math.pow(2, this.retries), 8000);
    this.retries++;
    await sleep(backoff);
    await this._connect();
  }

  // Send a MediaRecorder Blob (audio/webm;opus) to the socket.
  // Returns true if sent, false if socket wasn't open (caller can retry).
  async sendChunk(blob) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    const arrayBuffer = await blob.arrayBuffer();
    try {
      this.ws.send(arrayBuffer);
      return true;
    } catch {
      return false;
    }
  }

  async close() {
    this.closed = true;
    if (this.ws && this.ws.readyState <= 1) this.ws.close();
  }
}

export class ChunkedBackend {
  constructor({ endpoint, onText, onError, maxRetries = 3 }) {
    this.endpoint = endpoint;
    this.onText = onText;
    this.onError = onError;
    this.maxRetries = maxRetries;
  }

  async transcribeBlob(blob, meta = {}) {
    let attempt = 0;
    let lastErr = null;
    while (attempt < this.maxRetries) {
      try {
        const res = await fetch(this.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'audio/webm' },
          body: await blob.arrayBuffer(),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const text = data?.text || data?.transcript || '';
        if (text) this.onText?.(text, meta);
        return;
      } catch (e) {
        lastErr = e;
        await sleep(Math.min(1000 * Math.pow(2, attempt), 8000));
        attempt++;
      }
    }
    this.onError?.(lastErr);
  }
}
