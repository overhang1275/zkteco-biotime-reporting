import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type { PdfRenderInput } from "../../server/reporting/pdf/render";

type RenderReply = { ok: true; bytes: Uint8Array } | { ok: false; error: string };

export function renderPdfInThread(
  input: PdfRenderInput,
  signal: AbortSignal,
  onProgress: (completed: number) => void,
): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const control = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 2);
    const state = new Int32Array(control);
    const sourcePath = resolvePath(process.cwd(), "src/worker/processors/render-thread.ts");
    const worker = new Worker(existsSync(sourcePath) ? sourcePath : new URL("./render-thread.ts", import.meta.url), {
      execArgv: ["--import", "tsx"],
      workerData: { input, control },
    });
    let settled = false;
    const finish = (error?: Error, bytes?: Uint8Array) => {
      if (settled) return;
      settled = true;
      clearInterval(progressTimer);
      clearTimeout(deadlineTimer);
      signal.removeEventListener("abort", cancel);
      void worker.terminate();
      if (error) reject(error);
      else resolvePromise(Buffer.from(bytes!));
    };
    const cancel = () => {
      Atomics.store(state, 0, 1);
      finish(new Error("cancelled"));
    };
    const progressTimer = setInterval(() => {
      try {
        onProgress(Atomics.load(state, 1));
      } catch {
        cancel();
      }
    }, 5_000);
    const deadlineTimer = setTimeout(() => finish(new Error("render_timeout")), 5 * 60_000);
    signal.addEventListener("abort", cancel, { once: true });
    worker.once("message", (reply: RenderReply) => {
      if (reply.ok) finish(undefined, reply.bytes);
      else finish(new Error(reply.error));
    });
    worker.once("error", (error) => finish(new Error(error.message)));
    worker.once("exit", (code) => {
      if (code !== 0) finish(new Error("render_worker_failed"));
      else if (!settled) finish(new Error("render_worker_empty"));
    });
    if (signal.aborted) cancel();
  });
}
