import { ru } from '@motoservice/i18n';
import { Card, CardContent, CardHeader, CardTitle } from '@motoservice/ui';
import { useQuery } from '@tanstack/react-query';
import { metaQuery } from '../api/meta.ts';

/**
 * The start page for now: the server's version, as GET /api/v1/meta reports it, and the app it
 * offers phones. This page comes over the trusted HTTPS origin, so its SHA-256 is the one to check
 * the bootstrap page's download against (architecture §7.4).
 */
export function StatusPage() {
  return (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>{ru.app.status.heading}</CardTitle>
      </CardHeader>
      <CardContent>
        <ServerStatus />
      </CardContent>
    </Card>
  );
}

function ServerStatus() {
  const meta = useQuery(metaQuery);
  if (meta.data !== undefined) {
    return (
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{ru.app.status.serverVersion}</dt>
        <dd className="font-mono break-all">{meta.data.serverVersion}</dd>
        <dt className="text-muted-foreground">{ru.app.status.apiVersion}</dt>
        <dd className="font-mono">{meta.data.apiVersion}</dd>
        {meta.data.latestAppVersionName !== undefined &&
          meta.data.latestAppSha256 !== undefined && (
            <>
              <dt className="text-muted-foreground">{ru.app.status.appVersion}</dt>
              <dd className="font-mono break-all">{meta.data.latestAppVersionName}</dd>
              <dt className="text-muted-foreground">{ru.app.status.appChecksum}</dt>
              <dd className="font-mono break-words">{inGroupsOfFour(meta.data.latestAppSha256)}</dd>
            </>
          )}
      </dl>
    );
  }
  if (meta.isPending) {
    return <p className="text-sm text-muted-foreground">{ru.app.loading}</p>;
  }
  return <p className="text-sm text-destructive">{ru.app.status.unavailable}</p>;
}

/** A SHA-256 in groups of four, as the bootstrap page shows it, so that the two compare at a glance. */
function inGroupsOfFour(hex: string): string {
  return hex.replace(/(.{4})(?!$)/g, '$1 ');
}
