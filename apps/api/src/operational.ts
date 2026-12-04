import { randomUUID } from "node:crypto";
export function correlationId(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9._-]{1,80}$/.test(value)
    ? value
    : randomUUID();
}
export function requestLog(
  request: Record<string, unknown> & { url?: string },
) {
  return {
    id: request.id,
    method: request.method,
    url: request.url?.split("?")[0],
  };
}
