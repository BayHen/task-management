import { z } from "zod";
export function authFormSchema(register: boolean) {
  return z
    .object({
      email: z.email().max(254),
      password: z.string().min(12).max(128),
      confirmation: register
        ? z.string().min(12).max(128)
        : z.string().optional(),
      name: register ? z.string().trim().min(1).max(80) : z.string().optional(),
      workspaceName: register
        ? z.string().trim().min(1).max(80)
        : z.string().optional(),
    })
    .refine((value) => !register || value.password === value.confirmation, {
      path: ["confirmation"],
      message: "Passwords must match",
    });
}
export type AuthFields = z.infer<ReturnType<typeof authFormSchema>>;
// Inviters copy the whole link, so accept it as well as the bare token.
export function invitationToken(value: string) {
  return value.match(/#token=([\w-]+)/)?.[1] ?? value.trim();
}
