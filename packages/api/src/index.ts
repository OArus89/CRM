export { registerApi, SERVER_VERSION_HEADER } from './app.ts';
export {
  carryOverOf,
  carryOverOfGoingBack,
  finishGoingBack,
  finishRestore,
  leavesAnOwner,
  type GoingBackCarryOver,
  type RestoredData,
  type WentBack,
} from './modules/backups/restore.ts';
export { createDefaultSetup, isSetUp, setupStage } from './modules/setup/set-up.ts';
export type { Accounts, CarryOverOutcome } from './modules/users/carry-over.ts';
export type {
  ApiOptions,
  BackupOutcome,
  BackupService,
  CarryOver,
  PairedDevice,
  PairingInfo,
  ReceiveOutcome,
  RestoreRequest,
  RestoreRequestOutcome,
  RestoreResult,
} from './options.ts';
export { enforceRouteAccess, isRouteAccess } from './platform/access.ts';
export type { PermissionCode, RouteAccess, RouteRecord } from './platform/access.ts';
export { ApiError } from './platform/errors.ts';
export * from './platform/tls/workshop-ca.ts';
