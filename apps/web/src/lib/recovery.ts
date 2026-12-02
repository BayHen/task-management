import { ApiError } from "./api";
import { z } from "zod";
export const recoveryFormSchema = (reset: boolean) =>
  z
    .object({
      email: reset ? z.string().optional() : z.email().max(254),
      password: reset ? z.string().min(12).max(128) : z.string().optional(),
      confirmation: z.string().optional(),
    })
    .refine((value) => !reset || value.password === value.confirmation, {
      path: ["confirmation"],
      message: "Passwords must match",
    });
export type RecoveryFields = z.infer<ReturnType<typeof recoveryFormSchema>>;
export async function recoveryRequest(
  path: "/auth/forgot-password" | "/auth/reset-password",
  body: unknown,
) {
  // Recovery must remain usable when session coordination or browser storage is unavailable.
  const response = await fetch(
    (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api") + path,
    {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) throw new ApiError(response.status);
  return response.status === 204
    ? undefined
    : ((await response.json()) as {
        accepted: boolean;
        emailAvailable: boolean;
      });
}
