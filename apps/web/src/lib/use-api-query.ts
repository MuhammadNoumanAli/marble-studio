import { useCallback, useEffect, useState, type DependencyList } from "react";

export interface ApiQueryState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

export interface ApiQueryResult<T> extends ApiQueryState<T> {
  reload: () => void;
}

/**
 * Minimal fetch lifecycle for Phase 1 screens. The loader is intentionally read
 * from the closure and not listed as an effect dependency; pass its inputs in
 * `deps` instead.
 */
export function useApiQuery<T>(load: () => Promise<T>, deps: DependencyList): ApiQueryResult<T> {
  const [state, setState] = useState<ApiQueryState<T>>({ data: null, loading: true, error: null });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setState((previous) => ({ ...previous, loading: true, error: null }));

    load()
      .then((data) => {
        if (active) {
          setState({ data, loading: false, error: null });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setState((previous) => ({
            ...previous,
            loading: false,
            error: error instanceof Error ? error.message : "Request failed",
          }));
        }
      });

    return () => {
      active = false;
    };
  }, [...deps, revision]);

  const reload = useCallback(() => {
    setRevision((value) => value + 1);
  }, []);

  return { ...state, reload };
}
