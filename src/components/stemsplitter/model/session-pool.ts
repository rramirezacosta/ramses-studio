import os from 'node:os';
import * as ort from 'onnxruntime-node';
import type { ModelSource, SeparatorOptions } from '../types.js';
import { detectModelIo, type ModelIo } from './contract.js';

export interface LoadedSession {
  session: ort.InferenceSession;
  io: ModelIo;
}

function sessionOptions(options: SeparatorOptions): ort.InferenceSession.SessionOptions {
  return {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
    enableCpuMemArena: !options.lowMemory,
    enableMemPattern: !options.lowMemory,
    intraOpNumThreads: Math.max(1, os.availableParallelism()),
    interOpNumThreads: 1,
  };
}

async function createInferenceSession(source: ModelSource, options: SeparatorOptions) {
  const config = sessionOptions(options);
  return typeof source === 'string'
    ? ort.InferenceSession.create(source, config)
    : ort.InferenceSession.create(source, config);
}

export async function createSession(source: ModelSource, options: SeparatorOptions): Promise<LoadedSession> {
  console.log(`[model] creating ONNX session from ${typeof source === 'string' ? source : `${source.byteLength} in-memory bytes`}`);
  const session = await createInferenceSession(source, options);
  const io = detectModelIo(session);
  console.log(`[model] session loaded: contract=${io.contract} inputs=${JSON.stringify(session.inputNames)} outputs=${JSON.stringify(session.outputNames)}`);
  console.info('[StemSplitter] Using CPU inference.');
  return { session, io };
}

export async function releaseSessions(sessions: Iterable<LoadedSession>): Promise<void> {
  await Promise.all([...sessions].map(({ session }) => session.release()));
}
