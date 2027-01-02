import { describe, expect, it } from 'vitest';
import {
  IMPLIED_PERMISSIONS,
  isPermissionCode,
  isPreset,
  PERMISSIONS,
  PRESETS,
  presetPermissions,
  withImpliedPermissions,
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

describe('implied permissions', () => {
  it('give whoever reads every work order the right to read work orders', () => {
    expect([...withImpliedPermissions(['work_orders.read_all'])].sort()).toEqual([
      'work_orders.read',
      'work_orders.read_all',
    ]);
    expect([...withImpliedPermissions(['work_orders.read'])]).toEqual(['work_orders.read']);
    expect([...withImpliedPermissions([])]).toEqual([]);
  });

  it('imply only codes of the catalog, from codes of the catalog', () => {
    for (const [code, implied] of Object.entries(IMPLIED_PERMISSIONS)) {
      expect(isPermissionCode(code), code).toBe(true);
      for (const each of implied) expect(isPermissionCode(each), each).toBe(true);
    }
  });

  it('keep every code a preset holds, and add none beyond the catalog', () => {
    for (const preset of PRESETS) {
      const held = withImpliedPermissions(presetPermissions(preset));
      for (const code of presetPermissions(preset)) expect(held.has(code)).toBe(true);
      for (const code of held) expect(isPermissionCode(code)).toBe(true);
    }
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

  it('give the receptionist every code of work orders and the change log, but not the print details', () => {
    const receptionist = presetPermissions('receptionist');
    for (const code of PERMISSIONS.filter((each) => each.startsWith('work_orders.'))) {
      expect(receptionist, code).toContain(code);
    }
    expect(receptionist).toContain('audit.read');
    expect(receptionist).not.toContain('workshop.edit');
  });

  it('give the mechanic their own orders, lines without prices, statuses and comments, and no cancelling', () => {
    expect(presetPermissions('mechanic').filter((code) => code.startsWith('work_orders.'))).toEqual(
      ['work_orders.read', 'work_orders.edit', 'work_orders.status', 'work_orders.comment'],
    );
    expect(presetPermissions('mechanic')).not.toContain('audit.read');
  });

  it('let finance read every work order, and keep work orders from the seller in R1', () => {
    expect(presetPermissions('finance').filter((code) => code.startsWith('work_orders.'))).toEqual([
      'work_orders.read_all',
    ]);
    expect(withImpliedPermissions(presetPermissions('finance')).has('work_orders.read')).toBe(true);
    expect(presetPermissions('seller').filter((code) => code.startsWith('work_orders.'))).toEqual(
      [],
    );
  });

  it('keep the print details with the owner', () => {
    for (const preset of PRESETS.filter((name) => name !== 'owner')) {
      expect(presetPermissions(preset)).not.toContain('workshop.edit');
    }
    expect(presetPermissions('owner')).toContain('workshop.edit');
  });

  it('keep staff management with the owner', () => {
    for (const preset of PRESETS.filter((name) => name !== 'owner')) {
      expect(presetPermissions(preset)).not.toContain('users.manage');
      expect(presetPermissions(preset)).not.toContain('devices.manage');
    }
  });
});
