import { useParams, useSearch } from '@tanstack/react-router';

// The router's own types don't reach the pages (a Link's `to` types as any), so the pages read
// the address as unknown and check it, rather than trust an any.

/** The path parameter NAME of the page's route, such as the client's id in /clients/$clientId. */
export function usePathParam(name: string): string {
  const params: unknown = useParams({ strict: false });
  const value: unknown =
    typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined;
  if (typeof value !== 'string') throw new Error(`The route has no path parameter ${name}`);
  return value;
}

/** The page's search parameters, read by READ, which takes whatever the address holds. */
export function useSearchParams<T>(read: (search: Record<string, unknown>) => T): T {
  const search: unknown = useSearch({ strict: false });
  return read(typeof search === 'object' && search !== null ? { ...search } : {});
}
