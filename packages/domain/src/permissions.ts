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
  /**
   * See the work orders in one's scope, those one is assigned to or created (decision 5): the
   * list, the card, its histories, the comments and the print views (docs/modules/work-orders.md).
   * Every route of work orders requires it.
   */
  'work_orders.read',
  /** Widen the scope to every work order. It implies work_orders.read. */
  'work_orders.read_all',
  /** Create a work order, and accept a draft: intake. */
  'work_orders.create',
  /**
   * Change an open order's fields, and add, change and remove its lines, without prices
   * (decision 3).
   */
  'work_orders.edit',
  /** Set a line's price and discount (decisions 3 and 12). */
  'work_orders.prices',
  /** Set an order's responsible person and performers. */
  'work_orders.assign',
  /** Move an open order between statuses, on hold and back. */
  'work_orders.status',
  /** Record the client's decision on an estimate. */
  'work_orders.approve',
  /** Close a work order. */
  'work_orders.close',
  /** Cancel a work order (decision 8). */
  'work_orders.cancel',
  /** Comment on a work order, and attach photos once there are files. */
  'work_orders.comment',
  /** Change the workshop's print details (decision 9). */
  'workshop.edit',
  /** See the audit log, so far as a work order's change log (spec §12). */
  'audit.read',
] as const;

export type PermissionCode = (typeof PERMISSIONS)[number];

const CODES: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermissionCode(value: string): value is PermissionCode {
  return CODES.has(value);
}

/**
 * The codes a code implies: whoever holds the key holds the codes it lists too, whichever sets give
 * them. So a set with work_orders.read_all alone reads every work order, though each route of work
 * orders requires work_orders.read (docs/modules/work-orders.md, Permissions).
 */
export const IMPLIED_PERMISSIONS: Readonly<
  Partial<Record<PermissionCode, readonly PermissionCode[]>>
> = {
  'work_orders.read_all': ['work_orders.read'],
};

/**
 * CODES with every code they imply, and the codes those imply in turn: what a user who holds CODES
 * may do. The server gives a caller these, and the session lists them.
 */
export function withImpliedPermissions(
  codes: Iterable<PermissionCode>,
): ReadonlySet<PermissionCode> {
  const held = new Set<PermissionCode>();
  const add = (code: PermissionCode): void => {
    if (held.has(code)) return;
    held.add(code);
    for (const implied of IMPLIED_PERMISSIONS[code] ?? []) add(implied);
  };
  for (const code of codes) add(code);
  return held;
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
    // Every code of work orders, with no cap on prices (decision 12), and the change log
    // (decision 13); the print details stay the owner's (decision 9).
    'work_orders.read',
    'work_orders.read_all',
    'work_orders.create',
    'work_orders.edit',
    'work_orders.prices',
    'work_orders.assign',
    'work_orders.status',
    'work_orders.approve',
    'work_orders.close',
    'work_orders.cancel',
    'work_orders.comment',
    'audit.read',
  ],
  // Spec §2 gives the mechanic work orders, not the client list: a work order carries what the
  // app shows of its client. The mechanic has the vehicle in front of them, records readings, and
  // adds labor lines from the price list. They see the orders assigned to them (decision 5), add
  // lines without prices (decision 3), move an order on and comment; cancelling isn't theirs
  // (decision 8).
  mechanic: [
    'scan.resolve',
    'vehicles.read',
    'readings.create',
    'services.read',
    'work_orders.read',
    'work_orders.edit',
    'work_orders.status',
    'work_orders.comment',
  ],
  // A sale (R2) may need a new client. R2 decides what parts sales need of work orders.
  seller: ['scan.resolve', 'clients.read', 'clients.create', 'vehicles.read'],
  // The price list, for reports by service later, and every work order: which were charged what.
  finance: [
    'scan.resolve',
    'clients.read',
    'vehicles.read',
    'services.read',
    'work_orders.read_all',
  ],
};

/** The permissions a preset holds. The owner's include those later releases add. */
export function presetPermissions(preset: Preset): readonly PermissionCode[] {
  return preset === 'owner' ? PERMISSIONS : PRESET_PERMISSIONS[preset];
}
