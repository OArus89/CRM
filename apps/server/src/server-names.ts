import { isPermittedDnsName, isPermittedIp, type ServerNames } from '@motoservice/api';
import os from 'node:os';

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * The names the server certificate covers (architecture §7.1).
 * - With a listen address, that address; otherwise loopback plus every private address of the
 *   machine.
 * - `localhost` when listening on every interface, and `<hostname>.local` for mDNS.
 *
 * A listen address outside the private ranges is refused: the workshop CA can't cover it.
 */
export function serverNames(
  listen: string | undefined,
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
  hostname: string = os.hostname(),
): ServerNames {
  if (listen !== undefined && !isPermittedIp(listen)) {
    throw new Error(
      `The listen address ${listen} is not a private address; the workshop serves its LAN only`,
    );
  }
  const addresses =
    listen !== undefined
      ? [listen]
      : [
          '127.0.0.1',
          '::1',
          ...Object.values(interfaces)
            .flatMap((list) => list ?? [])
            .filter((info) => !info.internal)
            .map((info) => info.address),
        ];
  const host = hostname.toLowerCase();
  const dnsNames = [
    ...(listen === undefined ? ['localhost'] : []),
    ...(DNS_LABEL.test(host) ? [`${host}.local`] : []),
  ];
  return {
    dnsNames: unique(dnsNames.filter(isPermittedDnsName)),
    ipAddresses: unique(addresses.filter(isPermittedIp)),
  };
}

/** HTTPS addresses to show people: LAN addresses, or loopback when the server has no other. */
export function httpsUrls(names: ServerNames, port: number): string[] {
  const lan = lanHosts(names);
  const hosts = lan.length > 0 ? lan : [...names.ipAddresses, ...names.dnsNames];
  return hosts.map((host) => `https://${urlHost(host)}:${port}/`);
}

/**
 * The names another device on the LAN may reach the server by: its LAN addresses first, then its
 * mDNS name. None when the server has only loopback.
 */
export function lanHosts(names: ServerNames): string[] {
  const lanIps = names.ipAddresses.filter((ip) => !LOOPBACK.has(ip));
  if (lanIps.length === 0) return [];
  return [...lanIps, ...names.dnsNames.filter((name) => !LOOPBACK.has(name))];
}

/** HOST as a URL writes it: an IPv6 address in brackets. */
export function urlHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
