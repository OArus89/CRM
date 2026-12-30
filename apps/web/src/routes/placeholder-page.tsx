import { ru } from '@motoservice/i18n';

/** A section of the menu that isn't built yet (spec §4: every section is there from the start). */
export function PlaceholderPage({ title }: { readonly title: string }) {
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="text-muted-foreground">{ru.app.placeholder}</p>
    </div>
  );
}
