import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
let tail: Promise<unknown>;
beforeEach(() => {
  vi.resetModules();
  tail = Promise.resolve();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_key: string, fn: () => Promise<unknown>) => {
        const next = tail.then(fn);
        tail = next.catch(() => {});
        return next;
      },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const response = (status: number, data: unknown = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
describe("authenticated client lifecycle", () => {
  it("uses canonical session handling for Google and never refreshes a rejected Google credential", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(200, { accessToken: "google-session" }))
      .mockResolvedValueOnce(response(200, { id: "google-user" }))
      .mockResolvedValueOnce(response(401));
    vi.stubGlobal("fetch", fetcher);
    const client = await import("./api");
    await client.authenticate("/auth/google", {
      credential: "signed-google-token",
    });
    expect(await client.api("/auth/me")).toEqual({ id: "google-user" });
    await expect(
      client.authenticate("/auth/google", { credential: "invalid" }),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("deduplicates refresh and retries authenticated /auth/me on expiry", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(200, { accessToken: "old" }))
      .mockResolvedValueOnce(response(401))
      .mockResolvedValueOnce(response(200, { accessToken: "new" }))
      .mockResolvedValueOnce(response(200, { name: "B" }));
    vi.stubGlobal("fetch", fetcher);
    const client = await import("./api");
    await client.authenticate("/auth/login", {});
    expect(await client.api("/auth/me")).toEqual({ name: "B" });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it("does not rotate again for a delayed 401 from an older token generation", async () => {
    const late = deferred<Response>();
    let meCalls = 0;
    let refreshes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/auth/login"))
          return response(200, { accessToken: "old" });
        if (url.endsWith("/auth/refresh")) {
          refreshes++;
          return response(200, { accessToken: "new" });
        }
        if (++meCalls === 1) return late.promise;
        if (meCalls === 2) return response(401);
        return response(200, { ok: true });
      }),
    );
    const client = await import("./api");
    await client.authenticate("/auth/login", {});
    const a = client.api("/auth/me");
    await client.api("/workspaces");
    late.resolve(response(401));
    await a;
    expect(refreshes).toBe(1);
  });
  it("refreshes only once for concurrent requests in one tab", async () => {
    const wait = deferred<Response>();
    const fetcher = vi.fn(() => wait.promise);
    vi.stubGlobal("fetch", fetcher);
    const client = await import("./api");
    const a = client.restore();
    const b = client.restore();
    expect(a).toBe(b);
    await Promise.resolve();
    wait.resolve(response(200, { accessToken: "fresh" }));
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("serializes refresh cookie operations between separate tab module states", async () => {
    let active = 0;
    let max = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        active++;
        max = Math.max(max, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return response(200, { accessToken: "fresh" });
      }),
    );
    const tabA = await import("./api");
    vi.resetModules();
    const tabB = await import("./api");
    expect(await Promise.all([tabA.restore(), tabB.restore()])).toEqual([
      true,
      true,
    ]);
    expect(max).toBe(1);
  });
  it("clears private cache on expiry and account transition and rejects late data", async () => {
    const client = await import("./api");
    const cache = new QueryClient();
    client.onAuthReset(() => {
      void cache.cancelQueries();
      cache.clear();
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(response(200, { accessToken: "A" }))
        .mockResolvedValueOnce(response(200, { accessToken: "B" })),
    );
    await client.authenticate("/auth/login", {});
    cache.setQueryData(["me"], { name: "A" });
    await client.authenticate("/auth/login", {});
    expect(cache.getQueryData(["me"])).toBeUndefined();
    const late = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.endsWith("/auth/me")
          ? late.promise
          : Promise.resolve(response(200, { accessToken: "C" })),
      ),
    );
    const pending = client.api("/auth/me");
    const rejected = expect(pending).rejects.toBeInstanceOf(
      client.StaleAuthOperation,
    );
    await client.authenticate("/auth/login", {});
    late.resolve(response(200, { name: "A" }));
    await rejected;
    cache.setQueryData(["workspaces"], ["A"]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));
    expect(await client.restore(true)).toBe(false);
    expect(cache.getQueryData(["workspaces"])).toBeUndefined();
  });
  it("preserves auth state on temporary network/server failure", async () => {
    const client = await import("./api");
    const reset = vi.fn();
    client.onAuthReset(reset);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Network offline")),
    );
    await expect(client.restore()).rejects.toThrow("Network offline");
    expect(reset).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(503)));
    await expect(client.restore()).rejects.toMatchObject({ status: 503 });
    expect(reset).not.toHaveBeenCalled();
  });
  it("does not allow an in-flight refresh to resurrect a logged-out identity", async () => {
    const wait = deferred<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/auth/refresh")
          ? wait.promise
          : new Response(null, { status: 204 }),
      ),
    );
    const client = await import("./api");
    const refresh = client.restore();
    const cancelled = expect(refresh).rejects.toBeInstanceOf(
      client.StaleAuthOperation,
    );
    await Promise.resolve();
    await Promise.resolve();
    const signedOut = client.logout();
    wait.resolve(response(200, { accessToken: "stale" }));
    await cancelled;
    await signedOut;
    const spy = vi.fn().mockResolvedValue(response(200, { name: "anonymous" }));
    vi.stubGlobal("fetch", spy);
    await client.api("/auth/me");
    expect(spy.mock.calls[0]![1].headers.Authorization).toBeUndefined();
  });
  it("fails closed without cross-tab lock support instead of rotating unsafely", async () => {
    vi.stubGlobal("navigator", {});
    const client = await import("./api");
    await expect(client.restore()).rejects.toMatchObject({ status: 503 });
  });
});

describe("logout confirmation and cross-tab revisions", () => {
  function sharedBrowser() {
    const values = new Map<string, string>();
    const window = new EventTarget();
    vi.stubGlobal("window", window);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    return {
      window,
      values,
      deliver: () => {
        const event = new Event("storage");
        Object.defineProperty(event, "key", { value: "taskflow.auth-control" });
        window.dispatchEvent(event);
      },
    };
  }
  it.each([503, "network"] as const)(
    "keeps logout pending after %s and supports a confirmed retry",
    async (failure) => {
      sharedBrowser();
      const client = await import("./api");
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(response(200, { accessToken: "A" })),
      );
      await client.authenticate("/auth/login", {});
      const broken = vi.fn();
      if (failure === "network")
        broken.mockRejectedValue(new TypeError("Offline"));
      else broken.mockResolvedValue(response(503));
      vi.stubGlobal("fetch", broken);
      await expect(client.logout()).rejects.toBeDefined();
      await expect(client.restore()).rejects.toBeInstanceOf(
        client.LogoutPendingError,
      );
      expect(broken).toHaveBeenCalledTimes(1);
      await expect(
        client.authenticate("/auth/login", {}),
      ).rejects.toBeInstanceOf(client.LogoutPendingError);
      expect(broken).toHaveBeenCalledTimes(1);
      vi.resetModules();
      const reloaded = await import("./api");
      await expect(reloaded.restore()).rejects.toBeInstanceOf(
        reloaded.LogoutPendingError,
      );
      expect(broken).toHaveBeenCalledTimes(1);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
      );
      await reloaded.logout();
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(401)));
      expect(await reloaded.restore()).toBe(false);
    },
  );
  it("ignores delayed older storage notifications after a newer login without BroadcastChannel", async () => {
    const browser = sharedBrowser();
    vi.stubGlobal("BroadcastChannel", undefined);
    const tabA = await import("./api");
    const resetA = vi.fn();
    tabA.onAuthReset(resetA);
    vi.resetModules();
    const tabB = await import("./api");
    const resetB = vi.fn();
    tabB.onAuthReset(resetB);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(response(200, { accessToken: "A" })),
    );
    await tabA.authenticate("/auth/login", {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(response(200, { accessToken: "B" })),
    );
    await tabB.authenticate("/auth/login", {});
    const before = resetB.mock.calls.length;
    browser.deliver();
    expect(resetB.mock.calls.length).toBe(before);
    expect(resetA).toHaveBeenLastCalledWith("remote");
    const call = vi.fn().mockResolvedValue(response(200, { name: "B" }));
    vi.stubGlobal("fetch", call);
    expect(await tabB.api("/auth/me")).toEqual({ name: "B" });
    expect(call.mock.calls[0]![1].headers.Authorization).toBe("Bearer B");
    const stored = browser.values.get("taskflow.auth-control")!;
    expect(stored).not.toContain("Bearer");
    expect(Object.keys(JSON.parse(stored)).sort()).toEqual([
      "logoutPending",
      "revision",
    ]);
  });
  it("serializes concurrent account transitions and applies only the newest revision", async () => {
    const browser = sharedBrowser();
    const tabA = await import("./api");
    tabA.onAuthReset(() => {});
    vi.resetModules();
    const tabB = await import("./api");
    tabB.onAuthReset(() => {});
    let count = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(200, { accessToken: String(++count) })),
    );
    await Promise.all([
      tabA.authenticate("/auth/login", {}),
      tabB.authenticate("/auth/login", {}),
    ]);
    browser.deliver();
    const call = vi.fn().mockResolvedValue(response(200, { ok: true }));
    vi.stubGlobal("fetch", call);
    await tabB.api("/auth/me");
    expect(call.mock.calls[0]![1].headers.Authorization).toBe("Bearer 2");
  });
});

it("persists fail-closed logout intent before waiting for a refresh lock", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, v: string) => values.set(key, v),
    removeItem: (key: string) => values.delete(key),
  });
  const locked = deferred<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => locked.promise),
  );
  const tab = await import("./api");
  const refresh = tab.restore();
  const cancelled = expect(refresh).rejects.toBeInstanceOf(
    tab.StaleAuthOperation,
  );
  await Promise.resolve();
  await Promise.resolve();
  const signedOut = tab.logout();
  expect(values.has("taskflow.logout-intent")).toBe(true);
  vi.resetModules();
  const reloaded = await import("./api");
  await expect(reloaded.restore()).rejects.toBeInstanceOf(
    reloaded.LogoutPendingError,
  );
  locked.resolve(response(200, { accessToken: "old" }));
  await cancelled;
  await signedOut;
});

it("surfaces unavailable coordination storage as an availability error without crashing subscriptions", async () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Storage denied");
    },
  });
  const client = await import("./api");
  expect(() => client.onAuthReset(() => {})).not.toThrow();
  await expect(client.restore()).rejects.toMatchObject({ status: 503 });
});

it("does not let a login erase another tab's logout intent while reset delivery is delayed", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, v: string) => values.set(key, v),
    removeItem: (key: string) => values.delete(key),
  });
  const tabA = await import("./api");
  tabA.onAuthReset(() => {});
  vi.resetModules();
  const tabB = await import("./api");
  tabB.onAuthReset(() => {});
  const loginResponse = deferred<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url.endsWith("/auth/login")
        ? loginResponse.promise
        : Promise.resolve(response(503)),
    ),
  );
  const login = tabA.authenticate("/auth/login", {});
  const noLogin = expect(login).rejects.toBeInstanceOf(tabA.LogoutPendingError);
  await Promise.resolve();
  await Promise.resolve();
  const logout = tabB.logout();
  const failed = expect(logout).rejects.toMatchObject({ status: 503 });
  loginResponse.resolve(response(200, { accessToken: "never-used" }));
  await noLogin;
  await failed;
  await expect(tabA.restore()).rejects.toBeInstanceOf(tabA.LogoutPendingError);
  await expect(tabB.restore()).rejects.toBeInstanceOf(tabB.LogoutPendingError);
});

it("preserves explicit mutation method/body across a rejected-auth retry", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(response(200, { accessToken: "old" }))
    .mockResolvedValueOnce(response(401))
    .mockResolvedValueOnce(response(200, { accessToken: "new" }))
    .mockResolvedValueOnce(response(200, { ok: true }));
  vi.stubGlobal("fetch", fetcher);
  const client = await import("./api");
  await client.authenticate("/auth/login", {});
  await client.api("/workspaces/example", { name: "Updated" }, true, "PATCH");
  expect(fetcher.mock.calls[1]![1].method).toBe("PATCH");
  expect(fetcher.mock.calls[3]![1].method).toBe("PATCH");
  expect(fetcher.mock.calls[1]![1].body).toBe(fetcher.mock.calls[3]![1].body);
});

describe("protected mutation identity boundary", () => {
  function browser() {
    const values = new Map<string, string>();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
      removeItem: (k: string) => values.delete(k),
    });
    return values;
  }
  it.each(["revision", "logout"])(
    "blocks %s changes before an undelivered storage event can allow a mutation",
    async (kind) => {
      const values = browser();
      const fetcher = vi
        .fn()
        .mockResolvedValue(response(200, { accessToken: "A" }));
      vi.stubGlobal("fetch", fetcher);
      const client = await import("./api");
      await client.authenticate("/auth/login", {});
      const calls = fetcher.mock.calls.length;
      if (kind === "revision")
        values.set(
          "taskflow.auth-control",
          JSON.stringify({ revision: 10, logoutPending: false }),
        );
      else values.set("taskflow.logout-intent", "pending-operation");
      await expect(
        client.api("/workspaces/fixture", { name: "stale" }, true, "PATCH"),
      ).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(calls);
    },
  );
  it("does not replay an old mutation when a login supersedes its refresh retry", async () => {
    browser();
    const pending = deferred<Response>();
    let refreshStarted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/auth/login"))
          return response(200, { accessToken: "account" });
        if (url.endsWith("/auth/refresh")) {
          refreshStarted = true;
          return pending.promise;
        }
        return response(401);
      }),
    );
    const client = await import("./api");
    await client.authenticate("/auth/login", {});
    const result = client.api(
      "/workspaces/fixture",
      { name: "stale" },
      true,
      "PATCH",
    );
    const assertion = expect(result).rejects.toBeInstanceOf(
      client.StaleAuthOperation,
    );
    while (!refreshStarted) await Promise.resolve();
    const login = client.authenticate("/auth/login", {});
    pending.resolve(response(200, { accessToken: "refreshed" }));
    await assertion;
    await login;
  });
});

it("clears recovered credentials and cached data without clearing pending logout intent", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(response(200, { accessToken: "old" }));
  vi.stubGlobal("fetch", fetcher);
  const client = await import("./api");
  await client.authenticate("/auth/login", {});
  const query = new QueryClient();
  query.setQueryData(["private"], { secret: "synthetic" });
  const unsubscribe = client.onAuthReset(() => query.clear());
  await client.clearRecoveredAuth();
  expect(query.getQueryData(["private"])).toBeUndefined();
  fetcher.mockResolvedValue(response(401));
  expect(await client.restore()).toBe(false);
  fetcher.mockRejectedValue(new Error("offline"));
  await expect(client.logout()).rejects.toThrow();
  await client.clearRecoveredAuth();
  await expect(client.authenticate("/auth/login", {})).rejects.toBeInstanceOf(
    client.LogoutPendingError,
  );
  unsubscribe();
});

it.each([
  [503, "Email provider unavailable", "EMAIL_UNAVAILABLE"],
  [409, "Email provider unavailable", "EMAIL_UNAVAILABLE"],
  [409, "Already a member", "ALREADY_MEMBER"],
  [409, "Invitation already pending", "INVITATION_PENDING"],
  [409, "Unexpected server details", undefined],
])(
  "maps invitation error %s %s to a safe code",
  async (status, message, code) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(response(status as number, { message })),
    );
    const client = await import("./api");
    await expect(
      client.api("/workspaces/test/invitations", {
        email: "invitee@example.test",
      }),
    ).rejects.toMatchObject({ status, code });
  },
);
it("preserves the status when an error response is not JSON", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("Unavailable", { status: 503 })),
  );
  const client = await import("./api");
  await expect(
    client.api("/workspaces/test/invitations", {}),
  ).rejects.toMatchObject({ status: 503, code: undefined });
});
