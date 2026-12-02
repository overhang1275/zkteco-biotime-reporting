import { parentPort, workerData } from "node:worker_threads";
import { renderAttendancePdf, type PdfRenderInput } from "../../server/reporting/pdf/render.ts";

if (!parentPort) throw new Error("PDF renderer must run in a worker thread.");

const { input, control } = workerData as { input: PdfRenderInput; control: SharedArrayBuffer };
const state = new Int32Array(control);
try {
  const bytes = renderAttendancePdf(input, {
    isCancelled: () => Atomics.load(state, 0) === 1,
    onEmployeeComplete: (done) => { Atomics.store(state, 1, done); Atomics.notify(state, 1); },
    onWarning: () => undefined,
  });
  const transferable = Uint8Array.from(bytes);
  parentPort.postMessage({ ok: true, bytes: transferable }, [transferable.buffer]);
} catch (error) {
  parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : "render_failed" });
}
