/**
 * App-wide live cache updates driven by server events.
 *
 * Mounted once in the app shell so every view stays current without a manual
 * refresh, regardless of which page is open:
 * - `JOB_PROGRESS` fires once per scraped page and carries the updated job, so
 *   it writes that job straight into the cached job list (Jobs queue, Overview
 *   active jobs, sidebar active-job badge) without a refetch.
 * - `JOB_STATUS_CHANGE` and `JOB_LIST_CHANGE` refresh the job list after a
 *   short debounce.
 * - `LIBRARY_CHANGE` — emitted when a version's status or content changes —
 *   refreshes the library list, the system-health snapshot whose totals depend
 *   on the corpus (Overview KPIs, Libraries table, sidebar counts/footer), and
 *   the Overview activity chart, after the same debounce.
 */
import { useCallback, useEffect, useRef } from "react";
import { type EventPayloads, EventType } from "../../../events/types";
import type { PipelineJob } from "../../../pipeline/types";
import { useEventsSubscription } from "../api/hooks";
import { trpc } from "../api/trpc";

/** Delay that coalesces bursts of events into one refetch. */
const DEBOUNCE_MS = 250;

/** Stable subscription filter — module-level so its identity never changes across renders. */
const LIVE_EVENTS_INPUT = {
  events: [
    EventType.JOB_STATUS_CHANGE,
    EventType.JOB_PROGRESS,
    EventType.JOB_LIST_CHANGE,
    EventType.LIBRARY_CHANGE,
  ],
};

/**
 * Replaces one job in a cached `getJobs` result.
 *
 * @param current - The cached job list, or `undefined` when nothing is cached.
 * @param job - The updated job.
 * @returns `current` itself when it holds no job with `job.id`; otherwise a new
 *   object whose `jobs` array has that job replaced, in the same position.
 */
export function replaceJob(
  current: { jobs: PipelineJob[] } | undefined,
  job: PipelineJob,
): { jobs: PipelineJob[] } | undefined {
  if (!current) return current;
  const index = current.jobs.findIndex((existing) => existing.id === job.id);
  if (index === -1) return current;
  const jobs = current.jobs.slice();
  jobs[index] = job;
  return { ...current, jobs };
}

/**
 * Subscribes to pipeline/library events and updates or invalidates the
 * affected queries. Call once, high in the tree (see `App.tsx` `Shell`).
 */
export function useLiveInvalidation(): void {
  const utils = trpc.useUtils();
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const onEvent = useCallback(
    (event: { type: string; payload: unknown }) => {
      if (event.type === EventType.JOB_PROGRESS) {
        const { job } = event.payload as EventPayloads[EventType.JOB_PROGRESS];
        utils.getJobs.setData(undefined, (current) => replaceJob(current, job));
        return;
      }

      const key = event.type === EventType.LIBRARY_CHANGE ? "libraries" : "jobs";
      const existing = timers.current.get(key);
      if (existing) clearTimeout(existing);
      timers.current.set(
        key,
        setTimeout(() => {
          timers.current.delete(key);
          if (key === "libraries") {
            utils.listLibraries.invalidate();
            utils.getSystemHealth.invalidate();
            utils.getActivityHistory.invalidate();
          } else {
            utils.getJobs.invalidate();
          }
        }, DEBOUNCE_MS),
      );
    },
    [utils],
  );

  useEventsSubscription(LIVE_EVENTS_INPUT, onEvent);
}
