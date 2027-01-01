export { registerApi, SERVER_VERSION_HEADER } from './app.ts';
export {
  carryOverOf,
  carryOverOfGoingBack,
  finishGoingBack,
  finishRestore,
  type GoingBackCarryOver,
  type RestoredData,
  type WentBack,
} from './modules/backups/restore.ts';
export { setupStage } from './modules/setup/set-up.ts';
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
  SetupCode,
} from './options.ts';
export { isSetupCode, newSetupCode } from './platform/auth/codes.ts';
export { enforceRouteAccess, isRouteAccess } from './platform/access.ts';
export type { PermissionCode, RouteAccess, RouteRecord } from './platform/access.ts';
export { ApiError } from './platform/errors.ts';
export * from './platform/tls/workshop-ca.ts';
