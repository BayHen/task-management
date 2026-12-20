import { expect, it } from "vitest";
import { coreDictionary, message } from "./core-dictionary";
it("keeps core Vietnamese and English translations in parity", () => {
  expect(Object.keys(coreDictionary.vi).sort()).toEqual(
    Object.keys(coreDictionary.en).sort(),
  );
});
it("explains rate limiting in both locales", () => {
  for (const t of [coreDictionary.vi, coreDictionary.en])
    expect(message(t, { status: 429 })).toBe(t.rateLimited);
});

it("explains invitation failures without exposing server text in both locales", () => {
  for (const t of [coreDictionary.vi, coreDictionary.en]) {
    expect(message(t, { status: 503, code: "EMAIL_UNAVAILABLE" })).toBe(
      t.emailUnavailable,
    );
    expect(message(t, { status: 409, code: "EMAIL_UNAVAILABLE" })).toBe(
      t.emailUnavailable,
    );
    expect(message(t, { status: 409, code: "ALREADY_MEMBER" })).toBe(
      t.alreadyMember,
    );
    expect(message(t, { status: 409, code: "INVITATION_PENDING" })).toBe(
      t.invitationPending,
    );
    expect(message(t, { status: 409, code: "UNKNOWN" })).toBe(t.conflict);
    expect(message(t, { status: 403, code: "ALREADY_MEMBER" })).toBe(t.denied);
  }
});
