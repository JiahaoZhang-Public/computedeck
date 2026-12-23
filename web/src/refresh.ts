import { useEffect } from 'react';

/** Reads again; false says it failed. */
type Reload = () => Promise<unknown> | void;
const reloads = new Set<Reload>();

/** What the open page reads for itself from the service: Refresh reads it again. */
export function useRefresh(reload: Reload) {
  useEffect(() => {
    reloads.add(reload);
    return () => void reloads.delete(reload);
  }, [reload]);
}

export const reloadPage = async () =>
  (await Promise.all([...reloads].map((reload) => reload()))).every((ok) => ok !== false);
