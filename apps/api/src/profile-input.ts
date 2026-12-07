import { z } from "zod";

const text = (max: number) => z.string().trim().max(max);
export const availability = z.enum([
  "AVAILABLE",
  "BUSY",
  "AWAY",
  "DND",
  "OFFLINE",
]);
export const profileFields = z.strictObject({
  jobTitle: text(100).default(""),
  department: text(100).default(""),
  biography: text(2000).default(""),
  location: text(120).default(""),
  phone: text(40)
    .regex(/^[+\d\s().-]*$/)
    .default(""),
  website: z
    .union([
      z.literal(""),
      z
        .url()
        .max(500)
        .refine((v) => /^https?:\/\//i.test(v)),
    ])
    .default(""),
  availability: availability.default("AVAILABLE"),
  statusMessage: text(120).default(""),
  statusExpiresAt: z.iso.datetime().nullable().default(null),
  shareBiography: z.boolean().default(false),
  shareLocation: z.boolean().default(false),
  shareProfessional: z.boolean().default(false),
  shareContact: z.boolean().default(false),
});
export const profileUpdate = profileFields.extend({ name: text(80).min(1) });
export const preferenceInput = z.strictObject({
  locale: z.enum(["vi", "en"]).default("vi"),
  timezone: z
    .string()
    .max(80)
    .refine((value) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    })
    .default("Asia/Ho_Chi_Minh"),
  theme: z.enum(["light", "dark", "system"]).default("system"),
  dateFormat: z
    .enum(["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"])
    .default("DD/MM/YYYY"),
  timeFormat: z.enum(["12", "24"]).default("24"),
  firstDayOfWeek: z.enum(["monday", "sunday"]).default("monday"),
});
export function effectiveProfile(value: unknown, now = new Date()) {
  const p = profileFields.parse(value);
  if (p.statusExpiresAt && new Date(p.statusExpiresAt) <= now)
    return {
      ...p,
      availability: "AVAILABLE" as const,
      statusMessage: "",
      statusExpiresAt: null,
    };
  return p;
}
export function publicProfile(value: unknown) {
  const p = effectiveProfile(value);
  return {
    availability: p.availability,
    statusMessage: p.statusMessage,
    ...(p.shareBiography ? { biography: p.biography } : {}),
    ...(p.shareLocation ? { location: p.location } : {}),
    ...(p.shareProfessional
      ? { jobTitle: p.jobTitle, department: p.department, website: p.website }
      : {}),
    ...(p.shareContact ? { phone: p.phone } : {}),
  };
}
