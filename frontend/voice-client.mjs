function cooldown(response) {
  const value = response.headers.get('Retry-After');
  if (!value) return 0;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0;
}

async function request(path, {body, signal, requestId} = {}) {
  const headers = {};
  if (requestId) headers['X-Voice-Request-ID'] = requestId;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch('/voice/' + path, {
    method: body ? 'POST' : 'GET', body, signal, headers, credentials: 'same-origin',
  });
  if (!response.ok) {
    const details = (await response.json().catch(() => null))?.detail;
    const error = new Error(details?.message ?? `Voice request failed (HTTP ${response.status}).`);
    error.retryable = details?.retryable ?? response.status >= 500;
    error.retryAfter = cooldown(response);
    throw error;
  }
  return response.json();
}

export const voiceClient = {
  config: () => request('config'),
  transcribe(wav, {turn_id, request_id, language}, signal) {
    const body = new FormData();
    body.append('audio', wav, 'voice.wav');
    if (language) body.append('language', language);
    body.append('turn_id', turn_id);
    body.append('request_id', request_id);
    return request('transcribe', {body, signal, requestId: request_id});
  },
  interpret(body, signal) {
    return request('interpret', {body, signal, requestId: body.request_id});
  },
  propose(body, signal) {
    return request('propose', {body, signal, requestId: body.request_id});
  },
  answer(body, signal) {
    return request('answer', {body, signal, requestId: body.request_id});
  },
  predict(body, signal) {
    return request('predict', {body, signal, requestId: body.analysis_run_id});
  },
};
