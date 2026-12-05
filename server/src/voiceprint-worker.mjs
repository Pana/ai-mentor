import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { pcmToFloat } from './voiceprint.mjs';

// The speaker model on its own thread (see voiceprint.mjs): loads once, then turns each PCM16LE message into an embedding.
let extractor;
try {
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
  extractor = new sherpa.SpeakerEmbeddingExtractor({ model: workerData.modelPath, numThreads: workerData.numThreads, debug: 0 });
  parentPort.postMessage({ ready: true, dim: extractor.dim });
} catch (error) {
  parentPort.postMessage({ ready: false, error: String(error?.message ?? error) });
  process.exit(1);
}

parentPort.on('message', ({ id, pcm }) => {
  try {
    const stream = extractor.createStream();
    stream.acceptWaveform({ sampleRate: 16_000, samples: pcmToFloat(Buffer.from(pcm)) });
    stream.inputFinished();
    const vector = Float32Array.from(extractor.compute(stream));
    parentPort.postMessage({ id, vector: vector.buffer }, [vector.buffer]);
  } catch (error) {
    parentPort.postMessage({ id, error: String(error?.message ?? error) });
  }
});
