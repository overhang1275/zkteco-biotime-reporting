import { ApiError } from "./http";

export async function readBoundedFormData(request: Request, maximumBytes: number): Promise<FormData> {
  if (!request.body) throw new ApiError(400, "invalid_upload", "El cuerpo de la carga está vacío.");
  let bytes = 0;
  const boundedBody = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maximumBytes) throw new ApiError(413, "payload_too_large", "La carga supera 10 MiB.");
      controller.enqueue(chunk);
    },
  }));
  const init: RequestInit & { duplex: "half" } = {
    method: "POST", headers: request.headers, body: boundedBody, duplex: "half",
  };
  const boundedRequest = new Request(request.url, init);
  return boundedRequest.formData();
}
