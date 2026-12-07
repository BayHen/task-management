import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
export function sealEmail(value: unknown, secret: string) {
  const key = Buffer.from(
    hkdfSync("sha256", secret, "taskflow-email", "outbox-v1", 32),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
export function openEmail(value: string, secret: string): unknown {
  const data = Buffer.from(value, "base64");
  const key = Buffer.from(
    hkdfSync("sha256", secret, "taskflow-email", "outbox-v1", 32),
  );
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString("utf8"),
  );
}
