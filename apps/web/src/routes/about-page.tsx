import { ru } from '@motoservice/i18n';
import { Card, CardContent, CardHeader, CardTitle } from '@motoservice/ui';
import { useQuery } from '@tanstack/react-query';
import { metaQuery } from '../api/meta.ts';

/** What the build writes beside index.html: the third-party licence texts (packaging/notices.ts). */
const THIRD_PARTY_NOTICES = '/THIRD-PARTY-NOTICES.txt';

/**
 * Settings → About: the server's version, as GET /api/v1/meta reports it, the app it offers
 * phones, and the workshop CA's fingerprint. This page comes over the trusted HTTPS origin, so its
 * SHA-256s are the ones to check the bootstrap page's certificate and download against
 * (architecture §7.3, §7.4), and the bootstrap page says where to find them. Then the licence texts
 * of the libraries in the web client, whose licences ask them to go along with it (#44).
 */
export function AboutPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{ru.app.settings.about}</h1>
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>{ru.app.status.heading}</CardTitle>
        </CardHeader>
        <CardContent>
          <ServerStatus />
        </CardContent>
      </Card>
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>{ru.app.licences.heading}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          <a
            href={THIRD_PARTY_NOTICES}
            target="_blank"
            rel="noreferrer"
            className="text-link underline-offset-4 hover:underline"
          >
            {ru.app.licences.thirdParty}
          </a>
          <p className="text-muted-foreground">{ru.app.licences.thirdPartyHint}</p>
        </CardContent>
      </Card>
    </div>
  );
}

function ServerStatus() {
  const meta = useQuery(metaQuery);
  if (meta.data !== undefined) {
    return (
      <dl className="grid gap-y-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-6 sm:gap-y-2">
        <dt className="text-muted-foreground">{ru.app.status.serverVersion}</dt>
        <dd className="mb-2 font-mono break-all sm:mb-0">{meta.data.serverVersion}</dd>
        <dt className="text-muted-foreground">{ru.app.status.apiVersion}</dt>
        <dd className="mb-2 font-mono sm:mb-0">{meta.data.apiVersion}</dd>
        {meta.data.latestAppVersionName !== undefined &&
          meta.data.latestAppSha256 !== undefined && (
            <>
              <dt className="text-muted-foreground">{ru.app.status.appVersion}</dt>
              <dd className="mb-2 font-mono break-all sm:mb-0">{meta.data.latestAppVersionName}</dd>
              <dt className="text-muted-foreground">{ru.app.status.appChecksum}</dt>
              <dd className="mb-2 font-mono break-words sm:mb-0">
                {inGroupsOfFour(meta.data.latestAppSha256)}
              </dd>
            </>
          )}
        {meta.data.caFingerprint !== undefined && (
          <>
            <dt className="text-muted-foreground">{ru.app.status.caFingerprint}</dt>
            {/* As the bootstrap page shows it: colon-separated pairs, which break after a colon. */}
            <dd className="font-mono break-all">{meta.data.caFingerprint}</dd>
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
