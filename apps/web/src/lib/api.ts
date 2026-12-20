const base = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";
const controlKey = "taskflow.auth-control";
const intentKey = "taskflow.logout-intent";
let memoryIntent: string | null = null;
function readIntent() {
  try {
    return typeof window === "undefined"
      ? memoryIntent
      : localStorage.getItem(intentKey);
  } catch {
    throw new ApiError(503);
  }
}
function storeIntent(value: string) {
  try {
    if (typeof window === "undefined") memoryIntent = value;
    else localStorage.setItem(intentKey, value);
  } catch {
    throw new ApiError(503);
  }
}
function confirmIntent(value: string) {
  if (readIntent() !== value) return;
  try {
    if (typeof window === "undefined") memoryIntent = null;
    else localStorage.removeItem(intentKey);
  } catch {
    throw new ApiError(503);
  }
}
type Control = { revision: number; logoutPending: boolean };
type ResetReason =
  | "account"
  | "expired"
  | "logout-pending"
  | "logout"
  | "remote";
let accessToken: string | null = null;
export function currentAccessToken() {
  return accessToken;
}
let authEpoch = 0;
let pendingRefresh: Promise<boolean> | null = null;
let initialized = false;
let observedRevision = 0;
let logoutPending = false;
let memoryControl: Control = { revision: 0, logoutPending: false };
const listeners = new Set<(reason: ResetReason) => void>();
export class ApiError extends Error {
  constructor(
    public status: number,
    public code?: "EMAIL_UNAVAILABLE" | "ALREADY_MEMBER" | "INVITATION_PENDING",
  ) {
    super("Request failed");
  }
}
export class StaleAuthOperation extends Error {
  constructor() {
    super("Authentication operation superseded");
  }
}
export class LogoutPendingError extends ApiError {
  constructor() {
    super(409);
  }
}
function readControl(): Control {
  if (typeof window === "undefined")
    return {
      ...memoryControl,
      logoutPending: memoryControl.logoutPending || !!readIntent(),
    };
  try {
    const value = localStorage.getItem(controlKey);
    if (!value) return { revision: 0, logoutPending: !!readIntent() };
    const data: unknown = JSON.parse(value);
    if (
      typeof data !== "object" ||
      data === null ||
      !("revision" in data) ||
      !("logoutPending" in data) ||
      !Number.isSafeInteger(data.revision) ||
      typeof data.logoutPending !== "boolean"
    )
      throw new Error("Invalid coordination metadata");
    return {
      ...(data as Control),
      logoutPending: (data as Control).logoutPending || !!readIntent(),
    };
  } catch {
    throw new ApiError(503);
  }
}
function resetAuth(reason: ResetReason) {
  accessToken = null;
  authEpoch++;
  listeners.forEach((listener) => listener(reason));
}
function syncControl() {
  const control = readControl();
  if (
    control.revision > observedRevision ||
    (control.logoutPending && !logoutPending)
  ) {
    observedRevision = control.revision;
    logoutPending = control.logoutPending;
    resetAuth(logoutPending ? "logout-pending" : "remote");
  }
  return control;
}
function ensureCoordination() {
  if (initialized) return;
  const control = readControl();
  observedRevision = control.revision;
  logoutPending = control.logoutPending;
  if (typeof window !== "undefined")
    window.addEventListener("storage", (event) => {
      if (event.key === controlKey || event.key === intentKey) {
        try {
          syncControl();
        } catch {
          logoutPending = true;
          resetAuth("logout-pending");
        }
      }
    });
  initialized = true;
}
// Only called under the same Web Lock as the corresponding cookie mutation.
// Persistent metadata contains a revision and pending flag, never identity or credentials.
function commitControl(pending: boolean) {
  const control = readControl();
  const next = {
    revision: control.revision + 1,
    logoutPending: pending || !!readIntent(),
  };
  try {
    if (typeof window === "undefined") memoryControl = next;
    else localStorage.setItem(controlKey, JSON.stringify(next));
  } catch {
    throw new ApiError(503);
  }
  observedRevision = next.revision;
  logoutPending = next.logoutPending;
}
export function onAuthReset(listener: (reason: ResetReason) => void) {
  try {
    ensureCoordination();
  } catch {
    /* Operations surface availability errors; subscription itself must remain safe. */
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
async function authLock<T>(operation: () => Promise<T>): Promise<T> {
  ensureCoordination();
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request("taskflow-auth-cookie", operation);
  throw new ApiError(503);
}
const publicAuth = new Set([
  "/auth/login",
  "/auth/register",
  "/auth/google",
  "/auth/google/config",
  "/auth/google/challenge",
  "/auth/refresh",
  "/auth/logout",
]);
export async function api<T>(
  path: string,
  body?: unknown,
  retry = true,
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  headers?: Record<string, string>,
): Promise<T> {
  ensureCoordination();
  if (logoutPending && !publicAuth.has(path)) throw new LogoutPendingError();
  const epoch = authEpoch;
  const protectedRequest = !publicAuth.has(path);
  if (protectedRequest) {
    syncControl();
    if (logoutPending) throw new LogoutPendingError();
    if (epoch !== authEpoch) throw new StaleAuthOperation();
  }
  const sentToken = accessToken;
  const send = () =>
    fetch(base + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      credentials: "include",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        ...(sentToken ? { Authorization: "Bearer " + sentToken } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const mutation = (method ?? (body === undefined ? "GET" : "POST")) !== "GET";
  const response =
    protectedRequest && mutation
      ? await authLock(async () => {
          syncControl();
          if (logoutPending) throw new LogoutPendingError();
          if (epoch !== authEpoch) throw new StaleAuthOperation();
          return send();
        })
      : await send();
  if (protectedRequest) syncControl();
  if (epoch !== authEpoch) throw new StaleAuthOperation();
  if (response.status === 401 && retry && !publicAuth.has(path)) {
    const restored =
      (accessToken && accessToken !== sentToken) ||
      (await restore(true, sentToken));
    if (epoch !== authEpoch) throw new StaleAuthOperation();
    if (restored) return api<T>(path, body, false, method, headers);
  }
  if (!response.ok) {
    if (response.status === 401 && !publicAuth.has(path)) resetAuth("expired");
    let code: ApiError["code"];
    if (response.status === 409 || response.status === 503) {
      const payload: unknown = await response.json().catch(() => null);
      if (epoch !== authEpoch) throw new StaleAuthOperation();
      if (
        typeof payload === "object" &&
        payload !== null &&
        "message" in payload
      ) {
        if (payload.message === "Email provider unavailable")
          code = "EMAIL_UNAVAILABLE";
        else if (
          response.status === 409 &&
          payload.message === "Already a member"
        )
          code = "ALREADY_MEMBER";
        else if (
          response.status === 409 &&
          payload.message === "Invitation already pending"
        )
          code = "INVITATION_PENDING";
      }
    }
    throw new ApiError(response.status, code);
  }
  const data = response.status === 204 ? undefined : await response.json();
  if (epoch !== authEpoch) throw new StaleAuthOperation();
  return data as T;
}

export async function apiUpload<T>(
  path: string,
  file: File,
  progress: (percent: number) => void,
  retry = true,
): Promise<T> {
  ensureCoordination();
  syncControl();
  if (logoutPending) throw new LogoutPendingError();
  const epoch = authEpoch;
  const sentToken = accessToken;
  const response = await authLock(
    () =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        if (epoch !== authEpoch || logoutPending) {
          reject(new StaleAuthOperation());
          return;
        }
        const xhr = new XMLHttpRequest();
        xhr.open("POST", base + path);
        xhr.withCredentials = true;
        xhr.timeout = 60000;
        if (sentToken)
          xhr.setRequestHeader("Authorization", "Bearer " + sentToken);
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable)
            progress(Math.round((event.loaded / event.total) * 100));
        };
        xhr.onload = () =>
          resolve({ status: xhr.status, text: xhr.responseText });
        xhr.onerror = () => reject(new ApiError(503));
        xhr.ontimeout = () => reject(new ApiError(503));
        const form = new FormData();
        form.append("file", file);
        xhr.send(form);
      }),
  );
  syncControl();
  if (epoch !== authEpoch) throw new StaleAuthOperation();
  if (response.status === 401 && retry) {
    const restored =
      (accessToken && accessToken !== sentToken) ||
      (await restore(true, sentToken));
    if (epoch !== authEpoch) throw new StaleAuthOperation();
    if (restored) return apiUpload<T>(path, file, progress, false);
  }
  if (response.status === 401) resetAuth("expired");
  if (response.status < 200 || response.status >= 300)
    throw new ApiError(response.status);
  return JSON.parse(response.text) as T;
}

export async function apiDownload(path: string, retry = true): Promise<Blob> {
  ensureCoordination();
  syncControl();
  if (logoutPending) throw new LogoutPendingError();
  const epoch = authEpoch;
  const sentToken = accessToken;
  const response = await fetch(base + path, {
    credentials: "include",
    headers: sentToken ? { Authorization: "Bearer " + sentToken } : {},
  });
  syncControl();
  if (epoch !== authEpoch) throw new StaleAuthOperation();
  if (response.status === 401 && retry) {
    const restored =
      (accessToken && accessToken !== sentToken) ||
      (await restore(true, sentToken));
    if (epoch !== authEpoch) throw new StaleAuthOperation();
    if (restored) return apiDownload(path, false);
  }
  if (!response.ok) {
    if (response.status === 401) resetAuth("expired");
    throw new ApiError(response.status);
  }
  const blob = await response.blob();
  if (epoch !== authEpoch) throw new StaleAuthOperation();
  return blob;
}
export async function authenticate(
  path: "/auth/login" | "/auth/register" | "/auth/google",
  body: unknown,
) {
  ensureCoordination();
  resetAuth("account");
  await authLock(async () => {
    const control = syncControl();
    if (control.logoutPending || logoutPending) throw new LogoutPendingError();
    // Capture after acquiring the lock and observing older committed transitions.
    const epoch = authEpoch;
    const result = await api<{ accessToken: string }>(path, body, false);
    if (epoch !== authEpoch) throw new StaleAuthOperation();
    commitControl(false);
    if (logoutPending) {
      resetAuth("logout-pending");
      throw new LogoutPendingError();
    }
    accessToken = result.accessToken;
  });
}
export function restore(
  force = false,
  failedToken: string | null = accessToken,
) {
  try {
    ensureCoordination();
    syncControl();
  } catch (error) {
    return Promise.reject(error);
  }
  if (logoutPending) return Promise.reject(new LogoutPendingError());
  if (accessToken && !force) return Promise.resolve(true);
  if (!pendingRefresh) {
    const epoch = authEpoch;
    const running = authLock(async () => {
      syncControl();
      if (logoutPending) throw new LogoutPendingError();
      if (epoch !== authEpoch) throw new StaleAuthOperation();
      if (accessToken && (!force || accessToken !== failedToken)) return true;
      try {
        const result = await api<{ accessToken: string }>(
          "/auth/refresh",
          {},
          false,
        );
        if (epoch !== authEpoch) throw new StaleAuthOperation();
        accessToken = result.accessToken;
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          if (epoch === authEpoch) resetAuth("expired");
          return false;
        }
        throw error;
      }
    }).finally(() => {
      if (pendingRefresh === running) pendingRefresh = null;
    });
    pendingRefresh = running;
  }
  return pendingRefresh;
}
export async function clearRecoveredAuth() {
  resetAuth("account");
  try {
    ensureCoordination();
    await authLock(async () => {
      syncControl();
      commitControl(logoutPending);
      resetAuth("account");
    });
  } catch {
    // Recovery already succeeded on the server; local coordination must not misreport failure.
    resetAuth("account");
  }
}
export async function logout() {
  ensureCoordination();
  logoutPending = true;
  resetAuth("logout-pending");
  const intent = crypto.randomUUID();
  storeIntent(intent);
  await authLock(async () => {
    syncControl();
    commitControl(true);
    resetAuth("logout-pending");
    // Do not clear the persistent pending intent until the server acknowledges revocation.
    await api("/auth/logout", {}, false);
    confirmIntent(intent);
    commitControl(false);
    resetAuth(logoutPending ? "logout-pending" : "logout");
    if (logoutPending) throw new LogoutPendingError();
  });
}
