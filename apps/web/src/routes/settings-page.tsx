import { ru } from '@motoservice/i18n';
import { Link } from '@tanstack/react-router';
import { ChevronRight, Info } from 'lucide-react';

/** Settings: for now, only the about page. Users, roles and the workshop's settings come with auth. */
export function SettingsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{ru.app.sections.settings}</h1>
      <ul className="max-w-md divide-y rounded-lg border bg-card">
        <li>
          <Link
            to="/settings/about"
            className="flex min-h-14 items-center gap-3 rounded-lg px-4 py-3 transition-colors hover:bg-accent"
          >
            <Info aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{ru.app.settings.about}</span>
              <span className="block text-sm text-muted-foreground">
                {ru.app.settings.aboutHint}
              </span>
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          </Link>
        </li>
      </ul>
    </div>
  );
}
