import { ru } from '@motoservice/i18n';
import { Link } from '@tanstack/react-router';
import {
  ChevronRight,
  DatabaseBackup,
  Info,
  MonitorSmartphone,
  Printer,
  ReceiptText,
  type LucideIcon,
} from 'lucide-react';
import { useSignedIn } from '../auth/signed-in.ts';

/**
 * Settings: the pages the user may open, the price list (docs/modules/services.md, Web) and the
 * print details (docs/modules/work-orders.md, Web) among them. Users and roles come later
 * (spec §4).
 */
export function SettingsPage() {
  const { session } = useSignedIn();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{ru.app.sections.settings}</h1>
      <ul className="max-w-md divide-y rounded-lg border bg-card">
        {session.permissions.includes('services.read') && (
          <SettingsLink
            to="/settings/services"
            icon={ReceiptText}
            title={ru.app.settings.services}
            hint={ru.app.settings.servicesHint}
          />
        )}
        {session.permissions.includes('workshop.edit') && (
          <SettingsLink
            to="/settings/print-details"
            icon={Printer}
            title={ru.app.settings.printDetails}
            hint={ru.app.settings.printDetailsHint}
          />
        )}
        {session.permissions.includes('devices.manage') && (
          <SettingsLink
            to="/settings/devices"
            icon={MonitorSmartphone}
            title={ru.app.settings.devices}
            hint={ru.app.settings.devicesHint}
          />
        )}
        {session.permissions.includes('backups.manage') && (
          <SettingsLink
            to="/settings/backups"
            icon={DatabaseBackup}
            title={ru.app.settings.backups}
            hint={ru.app.settings.backupsHint}
          />
        )}
        <SettingsLink
          to="/settings/about"
          icon={Info}
          title={ru.app.settings.about}
          hint={ru.app.settings.aboutHint}
        />
      </ul>
    </div>
  );
}

function SettingsLink({
  to,
  icon: Icon,
  title,
  hint,
}: {
  readonly to:
    | '/settings/services'
    | '/settings/print-details'
    | '/settings/devices'
    | '/settings/backups'
    | '/settings/about';
  readonly icon: LucideIcon;
  readonly title: string;
  readonly hint: string;
}) {
  return (
    <li className="first:rounded-t-lg last:rounded-b-lg">
      <Link
        to={to}
        className="flex min-h-14 items-center gap-3 rounded-[inherit] px-4 py-3 transition-colors hover:bg-accent"
      >
        <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          <span className="block text-sm text-muted-foreground">{hint}</span>
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}
