import type os from 'node:os';
import { describe, expect, it } from 'vitest';
import { httpsUrls, lanHosts, pairingHosts, serverNames } from './server-names.ts';

const nic = (address: string, internal = false): os.NetworkInterfaceInfo =>
  ({
    address,
    internal,
    family: address.includes(':') ? 'IPv6' : 'IPv4',
  }) as os.NetworkInterfaceInfo;

const INTERFACES = {
  lo: [nic('127.0.0.1', true), nic('::1', true)],
  eth0: [nic('192.168.1.236'), nic('fe80::1'), nic('fd00::5')],
  wan: [nic('203.0.113.7')],
};

describe('serverNames', () => {
  it('covers loopback, private addresses and the host name on every interface', () => {
    expect(serverNames(undefined, INTERFACES, 'Workshop-PC')).toEqual({
      dnsNames: ['localhost', 'workshop-pc.local'],
      ipAddresses: ['127.0.0.1', '::1', '192.168.1.236', 'fd00::5'],
    });
  });

  it('covers only the listen address when one is set', () => {
    expect(serverNames('192.168.1.236', INTERFACES, 'workshop')).toEqual({
      dnsNames: ['workshop.local'],
      ipAddresses: ['192.168.1.236'],
    });
  });

  it('refuses a public listen address', () => {
    expect(() => serverNames('203.0.113.7', INTERFACES, 'workshop')).toThrow('203.0.113.7');
  });

  it('leaves out a host name that is not a DNS label', () => {
    expect(serverNames('192.168.1.236', INTERFACES, 'my_pc').dnsNames).toEqual([]);
  });

  it('puts the likeliest LAN address first: virtual interfaces last, IPv4 before IPv6', () => {
    const interfaces = {
      'vEthernet (WSL)': [nic('172.29.16.1'), nic('fd5e::1')],
      docker0: [nic('172.17.0.1')],
      wg0: [nic('10.8.0.2')],
      eth0: [nic('fd00::5'), nic('192.168.1.236')],
      br0: [nic('10.0.0.4')],
    };

    expect(serverNames(undefined, interfaces, 'workshop').ipAddresses).toEqual([
      '127.0.0.1',
      '::1',
      '192.168.1.236',
      '10.0.0.4',
      'fd00::5',
      '172.29.16.1',
      '172.17.0.1',
      '10.8.0.2',
      'fd5e::1',
    ]);
  });
});

describe('httpsUrls', () => {
  it("leaves out port 443, the scheme's own (#70)", () => {
    const names = {
      dnsNames: ['localhost'],
      ipAddresses: ['127.0.0.1', '192.168.1.236', 'fd00::5'],
    };

    expect(httpsUrls(names, 443)).toEqual(['https://192.168.1.236/', 'https://[fd00::5]/']);
  });

  it('shows LAN addresses, with IPv6 in brackets', () => {
    const names = { dnsNames: ['localhost', 'shop.local'], ipAddresses: ['127.0.0.1', 'fd00::5'] };

    expect(httpsUrls(names, 8443)).toEqual(['https://[fd00::5]:8443/', 'https://shop.local:8443/']);
  });

  it('falls back to loopback when there is nothing else', () => {
    expect(httpsUrls({ dnsNames: ['localhost'], ipAddresses: ['127.0.0.1'] }, 8443)).toEqual([
      'https://127.0.0.1:8443/',
      'https://localhost:8443/',
    ]);
  });
});

describe('lanHosts', () => {
  it('lists the LAN addresses, then the mDNS name, never loopback', () => {
    const names = {
      dnsNames: ['localhost', 'shop.local'],
      ipAddresses: ['127.0.0.1', '::1', '192.168.1.5', 'fd00::5'],
    };

    expect(lanHosts(names)).toEqual(['192.168.1.5', 'fd00::5', 'shop.local']);
  });

  it('is empty when the server has only loopback', () => {
    expect(lanHosts({ dnsNames: ['localhost', 'shop.local'], ipAddresses: ['127.0.0.1'] })).toEqual(
      [],
    );
  });
});

describe('pairingHosts', () => {
  it('names only the first three LAN addresses, then the mDNS name', () => {
    const names = {
      dnsNames: ['localhost', 'shop.local'],
      ipAddresses: ['127.0.0.1', '::1', '192.168.1.5', '10.0.0.4', 'fd00::5', 'fd00::6', 'fd00::7'],
    };

    expect(pairingHosts(names)).toEqual(['192.168.1.5', '10.0.0.4', 'fd00::5', 'shop.local']);
  });
});
