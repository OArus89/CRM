import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ACCESS_KEY } from './api/auth.ts';
import { endsSession, isRefusal, ServerResponseError } from './api/client.ts';
import { createAppRouter } from './router.tsx';
import './styles.css';

/**
 * A request refused for want of a session or a paired device, or by a server in safe mode: the
 * gate asks again where the browser stands.
 */
function askAccessAgain(error: Error) {
  if (endsSession(error) || isRefusal(error, 'SAFE_MODE')) {
    void queryClient.invalidateQueries({ queryKey: ACCESS_KEY });
  }
}

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: askAccessAgain }),
  mutationCache: new MutationCache({ onError: askAccessAgain }),
  defaultOptions: {
    queries: {
      // One quick retry, so that a lost connection shows within seconds. A refusal stays one.
      retry: (failures, error) =>
        failures < 1 && !(error instanceof ServerResponseError && error.status < 500),
    },
  },
});
const router = createAppRouter(queryClient);

const container = document.getElementById('root');
if (container === null) throw new Error('index.html has no #root element');

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
