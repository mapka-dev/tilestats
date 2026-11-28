import { parentPort, workerData } from "node:worker_threads";
import { tileDecoder } from "../decode/tile.ts";
import { openSource, type SourceKind, type TileRef } from "../sources/source.ts";
import { Stats } from "../stats/stats.ts";
import type { Limits } from "../types.ts";

export interface WorkerData {
  kind: SourceKind;
  path: string;
  limits: Limits;
}

export type ToWorker = { chunk: TileRef[] } | { end: true };
export type FromWorker = { ready: true } | { done: number } | { state: unknown };

const { kind, path, limits } = workerData as WorkerData;
const port = parentPort;
if (port === null) {
  throw new Error("run/worker is only loaded as a worker thread");
}

function named(path: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(`${path}: ${reason}`, { cause: error });
}

const post = (message: FromWorker): void => port.postMessage(message);

try {
  const source = await openSource(kind, path);
  try {
    const decode = await tileDecoder(source.format).catch((error) => {
      throw named(path, error);
    });
    const stats = new Stats(limits, true);
    // Messages are queued here so none is lost while a chunk is still being read.
    const queue: ToWorker[] = [];
    let wake: (() => void) | undefined;
    port.on("message", (message: ToWorker) => {
      queue.push(message);
      wake?.();
    });
    post({ ready: true });
    for (;;) {
      while (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const message = queue.shift() as ToWorker;
      if ("end" in message) {
        break;
      }
      let index = 0;
      for await (const bytes of source.read(message.chunk)) {
        const zooms = message.chunk[index++].zooms;
        try {
          decode(stats, bytes, zooms);
        } catch (error) {
          throw named(path, error);
        }
      }
      post({ done: message.chunk.length });
    }
    post({ state: stats.toJSON() });
  } finally {
    await source.close();
  }
} finally {
  port.close();
}
