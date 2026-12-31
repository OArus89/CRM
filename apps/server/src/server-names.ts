import { isPermittedDnsName, isPermittedIp, type ServerNames } from '@motoservice/api';
import os from 'node:os';

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Interfaces that are rarely the workshop LAN: containers, virtual machines and VPN tunnels, as
 * Linux and Windows name them. A Linux bridge such as `br0`, which often carries the LAN address,
 * doesn't match.
 */
const VIRTUAL_INTERFACE =
  /^(?:docker|br-|veth|virbr|vboxnet|vmnet|lxcbr|lxdbr|cni|flannel|wg|tun|tap|tailscale|zt|zerotier|wireguard|openvpn|vethernet|virtualbox|vmware)/i;

/** At most this many addresses go into the pairing QR code, so that it stays easy to scan. */
const PAIRING_ADDRESSES = 3;

/**
 * The names the server certificate covers (architecture §7.1).
 * - With a listen address, that address; otherwise loopback plus every private address of the
 *   machine, the likeliest LAN address first (`rankedAddresses`).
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
    listen !== undefined ? [listen] : ['127.0.0.1', '::1', ...rankedAddresses(interfaces)];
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
  return hosts.map((host) => siteUrl('https', host, port));
}

/** The URL of HOST's root, without the port when it is the scheme's own (443 or 80). */
export function siteUrl(scheme: 'http' | 'https', host: string, port: number): string {
  const ownPort = scheme === 'https' ? 443 : 80;
  return `${scheme}://${urlHost(host)}${port === ownPort ? '' : `:${port}`}/`;
}

/**
 * The names another device on the LAN may reach the server by: its LAN addresses first, then its
 * mDNS name. None when the server has only loopback.
 */
export function lanHosts(names: ServerNames, maxAddresses = Infinity): string[] {
  const lanIps = names.ipAddresses.filter((ip) => !LOOPBACK.has(ip)).slice(0, maxAddresses);
  if (lanIps.length === 0) return [];
  return [...lanIps, ...names.dnsNames.filter((name) => !LOOPBACK.has(name))];
}

/**
 * The hosts the pairing QR code names (architecture §7.4): the first few LAN addresses, then the
 * mDNS name. More would make the code dense, and the app needs only one that answers.
 */
export function pairingHosts(names: ServerNames): string[] {
  return lanHosts(names, PAIRING_ADDRESSES);
}

/** HOST as a URL writes it: an IPv6 address in brackets. */
export function urlHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

/**
 * The machine's own addresses, the likeliest LAN address first: addresses on interfaces that look
 * virtual go last, and IPv4 goes before IPv6, since every phone on a workshop LAN has IPv4.
 * Otherwise the order is the system's.
 */
function rankedAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>): string[] {
  const rank = (name: string, info: os.NetworkInterfaceInfo) =>
    (VIRTUAL_INTERFACE.test(name) ? 2 : 0) + (info.family === 'IPv4' ? 0 : 1);
  return Object.entries(interfaces)
    .flatMap(([name, list]) =>
      (list ?? [])
        .filter((info) => !info.internal)
        .map((info) => ({ rank: rank(name, info), info })),
    )
    .sort((a, b) => a.rank - b.rank)
    .map(({ info }) => info.address);
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
