import { ru } from '@motoservice/i18n';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter } from '@tanstack/react-router';
import { AuthGate } from './auth/auth-gate.tsx';
import { BackupsPage } from './backups/backups-page.tsx';
import { EditClientPage, NewClientPage } from './clients/client-form-pages.tsx';
import { ClientPage } from './clients/client-page.tsx';
import { ClientsPage, clientsSearch } from './clients/clients-page.tsx';
import { DevicesPage } from './devices/devices-page.tsx';
import { AboutPage } from './routes/about-page.tsx';
import { NotFoundPage } from './routes/not-found-page.tsx';
import { PlaceholderPage } from './routes/placeholder-page.tsx';
import { RootLayout } from './routes/root-layout.tsx';
import { SettingsPage } from './routes/settings-page.tsx';
import { NewServicePage, ServicePage } from './services/service-page.tsx';
import { ServicesPage, servicesSearch } from './services/services-page.tsx';
import {
  EditVehiclePage,
  NewVehiclePage,
  newVehicleSearch,
} from './vehicles/vehicle-form-pages.tsx';
import { VehiclePage } from './vehicles/vehicle-page.tsx';
import { VehiclesPage, vehiclesSearch } from './vehicles/vehicles-page.tsx';
import { PrintDetailsPage } from './workshop/print-details-page.tsx';

type RouterContext = { queryClient: QueryClient };

const rootRoute = createRootRouteWithContext<RouterContext>()({
  // The CRM opens only once the browser is signed in (architecture §10).
  component: () => (
    <AuthGate>
      <RootLayout />
    </AuthGate>
  ),
  notFoundComponent: NotFoundPage,
});

/** A section of the menu that isn't built yet. */
function placeholderRoute<const Path extends string>(path: Path, title: string) {
  return createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: () => <PlaceholderPage title={title} />,
  });
}

const routeTree = rootRoute.addChildren([
  placeholderRoute('/', ru.app.sections.home),
  placeholderRoute('/work-orders', ru.app.sections.workOrders),
  placeholderRoute('/calendar', ru.app.sections.calendar),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/clients',
    validateSearch: clientsSearch,
    component: ClientsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/clients/new', component: NewClientPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/clients/$clientId',
    component: ClientPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/clients/$clientId/edit',
    component: EditClientPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/vehicles',
    validateSearch: vehiclesSearch,
    component: VehiclesPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/vehicles/new',
    validateSearch: newVehicleSearch,
    component: NewVehiclePage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/vehicles/$vehicleId',
    component: VehiclePage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/vehicles/$vehicleId/edit',
    component: EditVehiclePage,
  }),
  placeholderRoute('/inventory', ru.app.sections.inventory),
  placeholderRoute('/sales', ru.app.sections.sales),
  placeholderRoute('/storage', ru.app.sections.storage),
  placeholderRoute('/finance', ru.app.sections.finance),
  placeholderRoute('/reports', ru.app.sections.reports),
  createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/settings/about', component: AboutPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/services',
    validateSearch: servicesSearch,
    component: ServicesPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/services/new',
    component: NewServicePage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/services/$serviceId',
    component: ServicePage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/print-details',
    component: PrintDetailsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/devices',
    component: DevicesPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings/backups',
    component: BackupsPage,
  }),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent' });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
