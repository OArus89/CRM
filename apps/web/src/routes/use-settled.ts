import { useEffect, useState } from 'react';

/**
 * VALUE once it has stayed the same for DELAY milliseconds; at first, VALUE as it is. A search
 * asks the server with it, once the typing pauses.
 */
export function useSettled<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}
