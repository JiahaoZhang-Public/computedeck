import { useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import type { ConfirmMore } from './ConfirmDialog';

export function useConfirm() {
  const [request, setRequest] = useState<
    ({ title: string; outcome: string; keep?: string } & ConfirmMore) | null
  >(null);
  const resolve = useRef<((confirmed: boolean) => void) | null>(null);
  useEffect(() => () => resolve.current?.(false), []);
  function finish(value: boolean) {
    resolve.current?.(value);
    resolve.current = null;
    setRequest(null);
  }
  return [
    (title: string, outcome: string, keep?: string, more?: ConfirmMore) =>
      new Promise<boolean>((done) => {
        resolve.current?.(false);
        resolve.current = done;
        setRequest({ title, outcome, keep, ...more });
      }),
    request ? (
      <ConfirmDialog {...request} close={() => finish(false)} confirm={() => finish(true)} />
    ) : null,
  ] as const;
}
