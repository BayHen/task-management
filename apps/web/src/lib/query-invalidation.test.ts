import { afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  createRealtimeInvalidator,
  invalidateTaskMove,
} from "./query-invalidation";

afterEach(() => vi.useRealTimers());

it("batches realtime moves by project and column, with a full refresh for events without column metadata", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const keys = [
    ["tasks", "w", "p", "workflowStatusId=from"],
    ["tasks", "w", "p", "workflowStatusId=to"],
    ["tasks", "w", "p", "workflowStatusId=unrelated"],
    ["tasks", "w", "other", "workflowStatusId=from"],
  ];
  keys.forEach((key) => client.setQueryData(key, []));
  const invalidator = createRealtimeInvalidator(client, "w");
  invalidator.schedule(false, {
    projectId: "p",
    workflowStatusIds: ["from", "to"],
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
    true,
    true,
    false,
    false,
  ]);
  invalidator.schedule();
  await vi.advanceTimersByTimeAsync(250);
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
    true,
    true,
    true,
    true,
  ]);
  invalidator.dispose();
  client.clear();
});

it("refreshes only the moved task columns and affected aggregates", async () => {
  const client = new QueryClient();
  const keys = [
    ["tasks", "w", "p", "workflowStatusId=from"],
    ["tasks", "w", "p", "workflowStatusId=to"],
    ["tasks", "w", "p", "workflowStatusId=other"],
    ["project", "w", "p"],
    ["members", "w"],
    ["tasks", "other", "p", "workflowStatusId=from"],
  ];
  for (const key of keys) client.setQueryData(key, {});
  await invalidateTaskMove(client, "w", "p", "from", "to");
  expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([
    true,
    true,
    false,
    true,
    false,
    false,
  ]);
  client.clear();
});

it("coalesces a burst into one request per active data query without refetching membership", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const tasks = vi.fn(async () => []);
  const members = vi.fn(async () => []);
  const observers = [
    new QueryObserver(client, {
      queryKey: ["tasks", "w", "p"],
      queryFn: tasks,
      initialData: [],
      staleTime: Infinity,
    }),
    new QueryObserver(client, {
      queryKey: ["members", "w"],
      queryFn: members,
      initialData: [],
      staleTime: Infinity,
    }),
  ];
  const unsubscribe = observers.map((observer) => observer.subscribe(() => {}));
  const invalidator = createRealtimeInvalidator(client, "w");
  for (let i = 0; i < 100; i++) invalidator.schedule();
  await vi.advanceTimersByTimeAsync(250);
  expect(tasks).toHaveBeenCalledTimes(1);
  expect(members).not.toHaveBeenCalled();
  invalidator.schedule(true);
  await vi.advanceTimersByTimeAsync(250);
  expect(members).toHaveBeenCalledTimes(1);
  invalidator.dispose();
  for (const stop of unsubscribe) stop();
  client.clear();
});

it("cancels pending refreshes when the workspace is unmounted", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const refresh = vi.spyOn(client, "invalidateQueries");
  const invalidator = createRealtimeInvalidator(client, "w");
  invalidator.schedule();
  invalidator.dispose();
  await vi.advanceTimersByTimeAsync(500);
  expect(refresh).not.toHaveBeenCalled();
  client.clear();
});

it("keeps a realtime update newer than a request already in flight", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  let releaseOld!: (value: { version: number }) => void;
  const fetchTask = vi
    .fn<() => Promise<{ version: number }>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseOld = resolve;
        }),
    )
    .mockResolvedValue({ version: 2 });
  const observer = new QueryObserver(client, {
    queryKey: ["task", "w", "p", "t"],
    queryFn: fetchTask,
    initialData: { version: 1 },
    staleTime: Infinity,
  });
  const unsubscribe = observer.subscribe(() => {});
  const oldRequest = observer.refetch();
  const invalidator = createRealtimeInvalidator(client, "w");
  invalidator.schedule();
  await vi.advanceTimersByTimeAsync(250);
  releaseOld({ version: 1 });
  await oldRequest;
  expect(client.getQueryData(["task", "w", "p", "t"])).toEqual({ version: 2 });
  invalidator.dispose();
  unsubscribe();
  client.clear();
});
