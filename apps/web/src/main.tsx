import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ACCESS_KEY } from './api/auth.ts';
import { SETUP_KEY } from './api/setup.ts';
import { endsSession, isRefusal, ServerResponseError } from './api/client.ts';
import { createAppRouter } from './router.tsx';
import './styles.css';

/**
 * A request refused for want of a session or a paired device, by a server in safe mode, or until
 * the user chooses a new password: the gate asks again where the browser stands, and whether the
 * server waits for its setup.
 */
function askAccessAgain(error: Error) {
  if (
    endsSession(error) ||
    isRefusal(error, 'SAFE_MODE') ||
    isRefusal(error, 'PASSWORD_CHANGE_REQUIRED')
  ) {
    void queryClient.invalidateQueries({ queryKey: ACCESS_KEY });
    void queryClient.invalidateQueries({ queryKey: SETUP_KEY });
  }
}

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: askAccessAgain }),
  mutationCache: new MutationCache({ onError: askAccessAgain }),
  defaultOptions: {
    // Sent whatever the browser says of the network, rather than held until it says it is online:
    // the server is on the LAN, which needs no internet, and a request that can't reach it fails,
    // so that a lost connection shows within seconds rather than as a read or a save that waits.
    queries: {
      networkMode: 'always',
      // Which 'always' turns off unless asked: once the network is back, what it kept from before is
      // read again, as a page that polls would anyway.
      refetchOnReconnect: true,
      // One quick retry, so that a lost connection shows within seconds. A refusal stays one.
      retry: (failures, error) =>
        failures < 1 && !(error instanceof ServerResponseError && error.status < 500),
    },
    mutations: { networkMode: 'always' },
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
