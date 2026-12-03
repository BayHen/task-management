import { describe, expect, it } from "vitest";
import { detectAttachmentType } from "../src/attachment.service";

describe("attachment content validation", () => {
  it("accepts only supported passive content", () => {
    expect(
      detectAttachmentType(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])),
    ).toBe("image/png");
    expect(detectAttachmentType(Buffer.from([255, 216, 255, 0]))).toBe(
      "image/jpeg",
    );
    expect(detectAttachmentType(Buffer.from("%PDF-1.7"))).toBe(
      "application/pdf",
    );
    expect(detectAttachmentType(Buffer.from("hello\nworld"))).toBe(
      "text/plain",
    );
  });

  it("rejects active content and binary data", () => {
    expect(() =>
      detectAttachmentType(Buffer.from("<script>x</script>")),
    ).toThrow();
    expect(() => detectAttachmentType(Buffer.from([77, 90, 0, 1]))).toThrow();
  });
});
