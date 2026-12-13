import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { encodeAvatar } from "../src/avatar";
import { notificationEnabled } from "../src/notification-preference";
import {
  effectiveProfile,
  preferenceInput,
  profileUpdate,
  publicProfile,
} from "../src/profile-input";

describe("account input and privacy", () => {
  it("honors each supported notification category with compatible defaults", () => {
    for (const [kind, category] of [
      ["TASK_ASSIGNED", "assignment"],
      ["TASK_STATUS_CHANGED", "status"],
      ["USER_MENTIONED", "mentions"],
      ["COMMENT_RECEIVED", "comments"],
      ["TASK_OVERDUE", "reminders"],
      ["PROJECT_UPDATED", "projects"],
    ]) {
      expect(notificationEnabled(kind!, {})).toBe(true);
      expect(notificationEnabled(kind!, { [category!]: false })).toBe(false);
    }
  });
  it("rejects identity, role changes, unsafe URLs and oversized fields", () => {
    for (const data of [
      { email: "other@example.test" },
      { role: "OWNER" },
      { website: "javascript:alert(1)" },
      { biography: "x".repeat(2001) },
    ])
      expect(profileUpdate.safeParse({ name: "Member", ...data }).success).toBe(
        false,
      );
  });
  it("expires status without changing stored personal details", () => {
    const p = effectiveProfile(
      {
        availability: "DND",
        statusMessage: "Focus",
        jobTitle: "Engineer",
        statusExpiresAt: "2026-01-01T00:00:00Z",
      },
      new Date("2026-02-01"),
    );
    expect(p.availability).toBe("AVAILABLE");
    expect(p.statusMessage).toBe("");
    expect(p.jobTitle).toBe("Engineer");
  });
  it("keeps optional personal information private by default", () => {
    const raw = {
      phone: "+84123456789",
      biography: "Private",
      location: "Home",
      jobTitle: "Engineer",
    };
    expect(publicProfile(raw)).toEqual({
      availability: "AVAILABLE",
      statusMessage: "",
    });
    expect(publicProfile({ ...raw, shareBiography: true })).toHaveProperty(
      "biography",
      "Private",
    );
    expect(publicProfile({ ...raw, shareBiography: true })).not.toHaveProperty(
      "phone",
    );
  });
  it("validates timezone and round trips preferences", () => {
    expect(
      preferenceInput.safeParse({ timezone: "Mars/Olympus" }).success,
    ).toBe(false);
    const p = preferenceInput.parse({
      locale: "en",
      theme: "dark",
      timezone: "Asia/Ho_Chi_Minh",
    });
    expect(preferenceInput.parse(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });
});
describe("avatar decoding", () => {
  it("rejects executable, SVG, truncated and oversized data", async () => {
    for (const bytes of [
      Buffer.from("MZ executable"),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from([255, 216, 255]),
      Buffer.alloc(5 * 1024 * 1024 + 1),
    ])
      await expect(encodeAvatar(bytes)).rejects.toThrow();
  });
  it("decodes supported formats and strips metadata", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const bytes = await sharp({
        create: { width: 80, height: 100, channels: 3, background: "red" },
      })
        .withMetadata({ orientation: 6 })
        .toFormat(format)
        .toBuffer();
      const output = await encodeAvatar(bytes);
      const meta = await sharp(output).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(512);
      expect(meta.height).toBe(512);
      expect(meta.exif).toBeUndefined();
    }
  });
  it("rejects images exceeding pixel limits", async () => {
    const bytes = await sharp({
      create: { width: 4100, height: 4100, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    await expect(encodeAvatar(bytes)).rejects.toThrow();
  });
  it("rejects empty images and dimensions above 8192", async () => {
    await expect(encodeAvatar(Buffer.alloc(0))).rejects.toThrow();
    const bytes = await sharp({
      create: { width: 8193, height: 1, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    await expect(encodeAvatar(bytes)).rejects.toThrow();
  });
  it("rejects animated WebP", async () => {
    const frame = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const other = await sharp({
      create: { width: 16, height: 16, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    const bytes = await sharp([frame, other], { join: { animated: true } })
      .webp()
      .toBuffer();
    expect((await sharp(bytes).metadata()).pages).toBe(2);
    await expect(encodeAvatar(bytes)).rejects.toThrow();
  });
});
