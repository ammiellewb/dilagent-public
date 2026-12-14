const SAMPLE_RATE = 16_000;
const STOP_TOLERANCE = 0.1;

export function downmix(buffer) {
  const mono = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) mono[i] += samples[i] / buffer.numberOfChannels;
  }
  return mono;
}

export function encodeWav(samples) {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const ascii = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.min(1, Math.max(-1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([bytes], {type: 'audio/wav'});
}

export async function convertToWav(recording, maxSeconds, audio = globalThis) {
  const decoder = new audio.AudioContext();
  let decoded;
  try {
    decoded = await decoder.decodeAudioData(await recording.arrayBuffer());
  } catch {
    throw new Error('This browser could not decode the recording. Try again or type the utterance.');
  } finally {
    await decoder.close();
  }
  if (!decoded.length || decoded.duration > maxSeconds + STOP_TOLERANCE) {
    throw new Error('Record a shorter utterance or type it.');
  }
  const frames = Math.round(decoded.length * SAMPLE_RATE / decoded.sampleRate);
  const resampler = new audio.OfflineAudioContext(1, frames, SAMPLE_RATE);
  const input = resampler.createBuffer(1, decoded.length, decoded.sampleRate);
  input.copyToChannel(downmix(decoded), 0);
  const source = resampler.createBufferSource();
  source.buffer = input;
  source.connect(resampler.destination);
  source.start(0);
  return encodeWav((await resampler.startRendering()).getChannelData(0));
}

function stopTracks(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export class VoiceRecorder {
  constructor({audio = globalThis, maxSeconds = 45} = {}) {
    this.audio = audio;
    this.maxSeconds = maxSeconds;
    this.active = null;
  }

  async start({onLevel, onLimit, onFailure}) {
    if (this.active) return false;
    const audio = this.audio;
    if (!audio.navigator?.mediaDevices?.getUserMedia || !audio.MediaRecorder ||
        !audio.AudioContext || !audio.OfflineAudioContext) {
      throw new Error('Microphone recording requires localhost or HTTPS and a supported browser. You can type instead.');
    }
    const context = new audio.AudioContext();
    const session = {context, stream: null, recorder: null, chunks: []};
    this.active = session;
    // Resume from the click before waiting for the browser permission prompt.
    const resumed = context.state === 'suspended' ? context.resume().catch(() => {}) : Promise.resolve();
    try {
      const stream = await audio.navigator.mediaDevices.getUserMedia({
        audio: {channelCount: {ideal: 1}, echoCancellation: true, noiseSuppression: true},
      });
      if (this.active !== session) {
        stopTracks(stream);
        return false;
      }
      session.stream = stream;
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
        .find(value => audio.MediaRecorder.isTypeSupported(value));
      const recorder = type ? new audio.MediaRecorder(stream, {mimeType: type}) : new audio.MediaRecorder(stream);
      session.recorder = recorder;
      session.complete = new Promise((resolve, reject) => {
        recorder.ondataavailable = event => { if (event.data.size) session.chunks.push(event.data); };
        recorder.onstop = () => {
          this.releaseCapture(session);
          resolve(session.chunks.length
            ? new Blob(session.chunks, {type: recorder.mimeType || session.chunks[0].type})
            : null);
        };
        recorder.onerror = () => {
          this.releaseCapture(session);
          const error = new Error('Microphone capture failed. Try again or type the utterance.');
          reject(error);
          onFailure(error);
        };
      });
      session.complete.catch(() => {});
      const analyser = context.createAnalyser();
      const input = context.createMediaStreamSource(stream);
      input.connect(analyser);
      const values = new Float32Array(analyser.fftSize);
      recorder.start();
      const started = audio.performance.now();
      session.timer = audio.setTimeout(onLimit, this.maxSeconds * 1000);
      const meter = () => {
        if (this.active !== session || recorder.state !== 'recording') return;
        analyser.getFloatTimeDomainData(values);
        const level = Math.sqrt(values.reduce((sum, sample) => sum + sample * sample, 0) / values.length);
        onLevel({level, seconds: (audio.performance.now() - started) / 1000});
        session.frame = audio.requestAnimationFrame(meter);
      };
      // A suspended meter must not hold up starting or stopping the actual recorder.
      void resumed.then(meter);
      return true;
    } catch (error) {
      this.releaseCapture(session);
      if (this.active !== session) return false;
      this.active = null;
      if (error.name === 'NotAllowedError' || error.name === 'NotFoundError') {
        throw new Error('Microphone permission was denied or no microphone was found. You can type instead.');
      }
      throw error;
    }
  }

  async stop() {
    const session = this.active;
    if (!session?.recorder) return null;
    this.audio.clearTimeout(session.timer);
    if (session.recorder.state !== 'inactive') session.recorder.stop();
    try {
      // onstop fires after the final dataavailable event.
      return await session.complete;
    } finally {
      this.releaseCapture(session);
      if (this.active === session) this.active = null;
    }
  }

  cancel() {
    const session = this.active;
    if (!session) return;
    this.active = null;
    if (session.recorder && session.recorder.state !== 'inactive') session.recorder.stop();
    this.releaseCapture(session);
  }

  releaseCapture(session) {
    this.audio.clearTimeout(session.timer);
    if (session.frame !== undefined) this.audio.cancelAnimationFrame(session.frame);
    stopTracks(session.stream);
    session.stream = null;
    if (session.context.state !== 'closed') void session.context.close().catch(() => {});
  }
}
