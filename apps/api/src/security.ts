import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
export const credentials = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((v) => v.toLowerCase().trim()),
    password: z.string().min(12).max(128),
  })
  .strict();
export const registration = credentials.extend({
  name: z.string().trim().min(1).max(80),
  workspaceName: z.string().trim().min(1).max(80),
});
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(48).toString("base64url");
