/**
 * The permission catalog (spec §2, architecture §10): every code a route can require. A code is
 * `<area>.<right>`. Most rights follow spec §2: read, create, edit, archive, post and close, with
 * separate codes for cost and finance data. Some name what a module needs beyond them, such as
 * `scan.resolve`, `backups.restore` and `readings.lower`. Each area's codes arrive with its
 * module.
 */
export const PERMISSIONS = [
  /** Look up what a scanned code refers to. */
  'scan.resolve',
  /** Add staff, deactivate them, and give them permission sets (AUTH-002, AUTH-003). */
  'users.manage',
  /** Pair PCs and phones, rename and revoke them (architecture §7.5). */
  'devices.manage',
  /** See the backups, make one on demand and download one (architecture §15). */
  'backups.manage',
  /**
   * Restore a backup, which replaces all of the workshop's data with it (architecture §15): what
   * the person responsible for restores holds (spec §14). With backups.manage, to see them.
   */
  'backups.restore',
  /** See the clients, and the possible duplicates of a new one (docs/modules/clients.md). */
  'clients.read',
  'clients.create',
  'clients.edit',
  /** Archive a client, and restore one from the archive. */
  'clients.archive',
  /** See the vehicles with their readings, and the vehicles that share a VIN (docs/modules/vehicles.md). */
  'vehicles.read',
  'vehicles.create',
  /** Edit a vehicle, including moving it to another client. */
  'vehicles.edit',
  /** Archive a vehicle, and restore one from the archive. */
  'vehicles.archive',
  /** Add a mileage or engine-hours reading that keeps its history in order. */
  'readings.create',
  /**
   * Add a reading out of order, lower than the one before it or higher than the one after it,
   * with a reason, and change the mileage unit of a vehicle with mileage readings (spec §6).
   */
  'readings.lower',
  /** See the price list, and pick a service for a work order line (docs/modules/services.md). */
  'services.read',
  /** Add a service to the price list. */
  'services.create',
  /** Edit a service, its price included. */
  'services.edit',
  /** Archive a service, and restore one from the archive. */
  'services.archive',
] as const;

export type PermissionCode = (typeof PERMISSIONS)[number];

const CODES: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermissionCode(value: string): value is PermissionCode {
  return CODES.has(value);
}

/** The role presets of spec §2, as `permission_sets.preset` names them. */
export const PRESETS = ['owner', 'receptionist', 'mechanic', 'seller', 'finance'] as const;

export type Preset = (typeof PRESETS)[number];

const PRESET_NAMES: ReadonlySet<string> = new Set(PRESETS);

export function isPreset(value: string): value is Preset {
  return PRESET_NAMES.has(value);
}

/**
 * What each preset holds besides the owner, who holds every permission. Presets live in the code,
 * not the database, so that a release that adds permissions extends them in every workshop.
 */
const PRESET_PERMISSIONS: Readonly<Record<Exclude<Preset, 'owner'>, readonly PermissionCode[]>> = {
  receptionist: [
    'scan.resolve',
    'clients.read',
    'clients.create',
    'clients.edit',
    'clients.archive',
    'vehicles.read',
    'vehicles.create',
    'vehicles.edit',
    'vehicles.archive',
    'readings.create',
    // Prices are the owner's to set (docs/modules/services.md, Permissions).
    'services.read',
  ],
  // Spec §2 gives the mechanic work orders, not the client list: a work order carries what the
  // app shows of its client. The mechanic has the vehicle in front of them, records readings, and
  // adds labor lines from the price list.
  mechanic: ['scan.resolve', 'vehicles.read', 'readings.create', 'services.read'],
  // A sale (R2) may need a new client.
  seller: ['scan.resolve', 'clients.read', 'clients.create', 'vehicles.read'],
  // The price list, for reports by service later.
  finance: ['scan.resolve', 'clients.read', 'vehicles.read', 'services.read'],
};

/** The permissions a preset holds. The owner's include those later releases add. */
export function presetPermissions(preset: Preset): readonly PermissionCode[] {
  return preset === 'owner' ? PERMISSIONS : PRESET_PERMISSIONS[preset];
}
