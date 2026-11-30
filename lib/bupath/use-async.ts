"use client";

import { useEffect, useState } from "react";
import { errorText } from "./api";

export type Async<T> = { data: T | null; loading: boolean; error: string | null; retry: () => void };

/**
 * Runs `run` whenever `key` changes (skipped while key is null), with loading and
 * error states and a retry. `data` keeps the last answer while a new one loads.
 */
export function useAsync<T>(key: string | null, run: (signal: AbortSignal) => Promise<T>): Async<T> {
  const [s, setS] = useState<{ stamp: string | null; data: T | null; error: string | null }>({ stamp: null, data: null, error: null });
  const [tick, setTick] = useState(0);
  const stamp = key === null ? null : `${tick}#${key}`;
  useEffect(() => {
    if (stamp === null) return;
    const ctl = new AbortController();
    run(ctl.signal).then(
      (data) => setS({ stamp, data, error: null }),
      (e) => { if ((e as Error).name !== "AbortError") setS((p) => ({ stamp, data: p.data, error: errorText(e) })); },
    );
    return () => ctl.abort();
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = stamp !== null && s.stamp === stamp;
  return { data: s.data, loading: stamp !== null && !fresh, error: fresh ? s.error : null, retry: () => setTick((x) => x + 1) };
}
