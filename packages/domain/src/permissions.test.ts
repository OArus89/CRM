import { describe, expect, it } from 'vitest';
import {
  isPermissionCode,
  isPreset,
  PERMISSIONS,
  PRESETS,
  presetPermissions,
} from './permissions.ts';

describe('the permission catalog', () => {
  it('names each permission once, as <area>.<right>', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
    for (const code of PERMISSIONS) expect(code).toMatch(/^[a-z][a-z_]*\.[a-z][a-z_]*$/);
  });

  it('knows its own codes and no others', () => {
    expect(isPermissionCode('scan.resolve')).toBe(true);
    expect(isPermissionCode('work_orders.teleport')).toBe(false);
    expect(isPermissionCode('toString')).toBe(false);
  });
});

describe('presets', () => {
  it('are the five of spec §2', () => {
    expect(PRESETS).toEqual(['owner', 'receptionist', 'mechanic', 'seller', 'finance']);
    expect(isPreset('mechanic')).toBe(true);
    expect(isPreset('constructor')).toBe(false);
  });

  it('give the owner every permission, and the others only codes of the catalog', () => {
    expect(presetPermissions('owner')).toEqual(PERMISSIONS);
    for (const preset of PRESETS) {
      for (const code of presetPermissions(preset)) expect(isPermissionCode(code)).toBe(true);
    }
  });

  it('keep the client list from the mechanic, and readings out of order with the owner', () => {
    expect(presetPermissions('mechanic')).not.toContain('clients.read');
    expect(presetPermissions('mechanic')).toEqual(
      expect.arrayContaining(['vehicles.read', 'readings.create']),
    );
    for (const preset of PRESETS.filter((name) => name !== 'owner')) {
      expect(presetPermissions(preset)).not.toContain('readings.lower');
    }
  });

  it('show the price list to the receptionist, the mechanic and finance, and let only the owner change it', () => {
    for (const preset of ['receptionist', 'mechanic', 'finance'] as const) {
      expect(presetPermissions(preset)).toContain('services.read');
    }
    expect(presetPermissions('seller').filter((code) => code.startsWith('services.'))).toEqual([]);
    for (const preset of PRESETS.filter((name) => name !== 'owner')) {
      for (const code of ['services.create', 'services.edit', 'services.archive'] as const) {
        expect(presetPermissions(preset)).not.toContain(code);
      }
    }
  });

  it('keep staff management with the owner', () => {
    for (const preset of PRESETS.filter((name) => name !== 'owner')) {
      expect(presetPermissions(preset)).not.toContain('users.manage');
      expect(presetPermissions(preset)).not.toContain('devices.manage');
    }
  });
});
