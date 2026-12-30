import { ru } from '@motoservice/i18n';
import { Link } from '@tanstack/react-router';
import { SECTIONS } from '../sections.ts';

/** The sections of the menu, in the sidebar on a PC and in the drawer on a narrow screen. */
export function SectionNav({ onNavigate }: { readonly onNavigate?: () => void }) {
  return (
    <nav aria-label={ru.app.menu.label}>
      <ul className="flex flex-col gap-1">
        {SECTIONS.map(({ path, label, icon: Icon }) => (
          <li key={path}>
            <Link
              to={path}
              activeOptions={{ exact: path === '/' }}
              onClick={onNavigate}
              className="flex h-11 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground data-[status=active]:[&>svg]:text-primary"
            >
              <Icon aria-hidden="true" className="size-5 shrink-0" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
