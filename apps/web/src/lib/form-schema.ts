import { z } from "zod";
export function authFormSchema(register: boolean) {
  return z.object({
    email: z.email().max(254),
    password: z.string().min(12).max(128),
    name: register ? z.string().trim().min(1).max(80) : z.string().optional(),
    workspaceName: register
      ? z.string().trim().min(1).max(80)
      : z.string().optional(),
  });
}
export type AuthFields = z.infer<ReturnType<typeof authFormSchema>>;
