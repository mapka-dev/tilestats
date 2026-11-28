import { extname } from "node:path";
import { Worker } from "node:worker_threads";
import { tileDecoder } from "../decode/tile.ts";
import { openSource, type SourceKind, type TileRef, type TileSource } from "../sources/source.ts";
import { Stats } from "../stats/stats.ts";
import type { Limits, Options, Sample } from "../types.ts";
import { sampleRefs } from "./sample.ts";
import type { FromWorker, ToWorker, WorkerData } from "./worker.ts";

export interface RunOptions {
  threads: number;
  limits: Limits;
  sample: false | Sample;
  chunkBytes?: number;
  signal?: AbortSignal;
  onProgress?: Options["onProgress"];
}

/** Compressed bytes per chunk. */
export const CHUNK_BYTES = 4 * 1024 * 1024;

function chunksOf<Ref extends TileRef>(refs: readonly Ref[], chunkBytes: number): Ref[][] {
  const chunks: Ref[][] = [];
  let current: Ref[] = [];
  let bytes = 0;
  for (const ref of refs) {
    current.push(ref);
    bytes += ref.size;
    if (bytes >= chunkBytes) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function namedError(path: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(`${path}: ${reason}`, { cause: error });
}

/** Chunks a worker holds at once, so it never idles waiting for the next one. */
const IN_FLIGHT = 2;

async function collectInline(
  source: TileSource,
  path: string,
  chunks: TileRef[][],
  total: number,
  options: RunOptions,
): Promise<Stats> {
  const { signal, onProgress } = options;
  const decode = await tileDecoder(source.format).catch((error) => {
    throw namedError(path, error);
  });
  const stats = new Stats(options.limits, true);
  let done = 0;
  for (const chunk of chunks) {
    signal?.throwIfAborted();
    let index = 0;
    for await (const bytes of source.read(chunk)) {
      try {
        decode(stats, bytes, chunk[index++].zooms);
      } catch (error) {
        throw namedError(path, error);
      }
    }
    done += chunk.length;
    onProgress?.({ done, total });
  }
  return stats;
}

function collectInWorkers(
  kind: SourceKind,
  path: string,
  chunks: TileRef[][],
  total: number,
  count: number,
  options: RunOptions,
): Promise<Stats> {
  const { signal, onProgress } = options;
  const workerUrl = new URL(
    `./worker${extname(new URL(import.meta.url).pathname)}`,
    import.meta.url,
  );
  const workerData: WorkerData = { kind, path, limits: options.limits };
  const workers: Worker[] = [];
  const exits: Promise<unknown>[] = [];
  const states: Stats[] = [];
  let next = 0;
  let done = 0;
  let settled = false;

  return new Promise<Stats>((resolve, reject) => {
    const settle = (finish: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      for (const worker of workers) {
        void worker.terminate();
      }
      void Promise.all(exits).then(finish);
    };
    const fail = (error: unknown): void => settle(() => reject(error));
    const onAbort = (): void => fail(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });

    const send = (worker: Worker, message: ToWorker): void => worker.postMessage(message);
    const feed = (worker: Worker, ended: { value: boolean }): void => {
      if (next < chunks.length) {
        send(worker, { chunk: chunks[next++] });
      } else if (!ended.value) {
        ended.value = true;
        send(worker, { end: true });
      }
    };

    try {
      for (let i = 0; i < count; i++) {
        spawn();
      }
    } catch (error) {
      fail(error);
    }

    function spawn(): void {
      const worker = new Worker(workerUrl, { workerData });
      const ended = { value: false };
      let finished = false;
      workers.push(worker);
      exits.push(new Promise((exit) => worker.once("exit", exit)));
      worker.on("message", (message: FromWorker) => {
        if (settled) {
          return;
        }
        try {
          if ("ready" in message) {
            for (let n = 0; n < IN_FLIGHT; n++) {
              feed(worker, ended);
            }
          } else if ("done" in message) {
            done += message.done;
            feed(worker, ended);
            onProgress?.({ done, total });
          } else {
            finished = true;
            states.push(Stats.fromJSON(message.state));
            if (states.length === count) {
              const merged = Stats.merge(...states);
              settle(() => resolve(merged));
            }
          }
        } catch (error) {
          fail(error);
        }
      });
      worker.once("error", fail);
      worker.once("messageerror", fail);
      worker.once("exit", (code) => {
        if (!finished) {
          fail(new Error(`${path}: worker exited with code ${code} before finishing`));
        }
      });
    }
  });
}

export async function collectArchive(
  kind: SourceKind,
  path: string,
  options: RunOptions,
): Promise<Stats> {
  const { signal } = options;
  signal?.throwIfAborted();
  const source = await openSource(kind, path);
  try {
    const listed = await source.list();
    signal?.throwIfAborted();
    const refs = options.sample === false ? listed : sampleRefs(listed, options.sample);
    const chunks = chunksOf(refs, options.chunkBytes ?? CHUNK_BYTES);
    const count = Math.min(options.threads, chunks.length);
    if (count <= 1) {
      return await collectInline(source, path, chunks, refs.length, options);
    }
    return await collectInWorkers(kind, path, chunks, refs.length, count, options);
  } finally {
    await source.close();
  }
}
