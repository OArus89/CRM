/**
 * The permission catalog (spec §2, architecture §10): every code a route can require. A code is
 * `<area>.<right>`. The rights follow spec §2: read, create, edit, archive, post and close, with
 * separate codes for cost and finance data. Each area's codes arrive with its module.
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
  receptionist: ['scan.resolve'],
  mechanic: ['scan.resolve'],
  seller: ['scan.resolve'],
  finance: ['scan.resolve'],
};

/** The permissions a preset holds. The owner's include those later releases add. */
export function presetPermissions(preset: Preset): readonly PermissionCode[] {
  return preset === 'owner' ? PERMISSIONS : PRESET_PERMISSIONS[preset];
}
