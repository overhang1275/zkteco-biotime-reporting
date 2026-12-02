export function readRequiredSecret(name: string, minimumBytes = 32): string {
  const value = process.env[name];
  if (!value || Buffer.byteLength(value, "utf8") < minimumBytes) {
    throw new Error(`${name} debe configurarse con al menos ${minimumBytes} bytes.`);
  }
  return value;
}

export function readAppOrigin(): URL {
  const value = process.env.APP_ORIGIN;
  if (!value) throw new Error("APP_ORIGIN debe contener el origen canónico de la aplicación.");
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    throw new Error("APP_ORIGIN debe ser una URL de origen válida.");
  }
  if (origin.origin !== value || (origin.protocol !== "http:" && origin.protocol !== "https:")) {
    throw new Error("APP_ORIGIN debe incluir solamente esquema, host y puerto.");
  }
  if (process.env.NODE_ENV === "production" && origin.protocol !== "https:") {
    throw new Error("APP_ORIGIN debe usar HTTPS en producción.");
  }
  return origin;
}

export function canonicalRedirect(headers: Headers, pathname: string): string | null {
  const canonicalOrigin = readAppOrigin();
  const host = (headers.get("x-forwarded-host") ?? headers.get("host"))?.split(",", 1)[0]?.trim();
  if (!host) return null;

  const protocol = (headers.get("x-forwarded-proto") ?? canonicalOrigin.protocol.slice(0, -1))
    .split(",", 1)[0]
    .trim();
  try {
    return new URL(`${protocol}://${host}`).origin === canonicalOrigin.origin
      ? null
      : new URL(pathname, canonicalOrigin).toString();
  } catch {
    return new URL(pathname, canonicalOrigin).toString();
  }
}

export function isSameOriginRequest(request: Request): boolean {
  const requestOrigin = request.headers.get("origin");
  if (!requestOrigin) return false;
  try {
    return new URL(requestOrigin).origin === readAppOrigin().origin;
  } catch {
    return false;
  }
}
