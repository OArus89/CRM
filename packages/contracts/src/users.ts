import {
  LOGIN_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_READ_MAX_LENGTH,
  PRESETS,
  USER_PERMISSION_SETS_MAX,
  USER_STATUSES,
} from '@motoservice/domain';
import { z } from 'zod';
import { DEVICE_KINDS } from './devices.ts';

const ID = z.string().min(1).max(64);

/**
 * The caller's own password, which confirms a change to the owners (docs/modules/users.md, decision
 * 4). As signing in: any password an account may have, whatever the rule for new ones becomes.
 */
const callerPassword = z
  .string()
  .max(PASSWORD_READ_MAX_LENGTH)
  .optional()
  .describe(
    "The caller's own password, which confirms a change to who the active owners are, or to an owner's password or login: without it such a change gets PASSWORD_CONFIRMATION_REQUIRED, a wrong one gets WRONG_PASSWORD, and too many wrong ones RATE_LIMITED. A change that doesn't need it ignores it, and an empty one counts as none",
  );

const version = z
  .number()
  .int()
  .describe('The version of the user as the client read it: an older one gets CONFLICT');

/** The fields a user is created with, and an edit may change (docs/modules/users.md). */
const userFields = {
  login: z
    .string()
    .trim()
    .min(1)
    .max(LOGIN_MAX_LENGTH)
    .describe(
      'What the user signs in with: letters of any script, digits, and . _ - @, with no spaces; anything else gets VALIDATION_FAILED. The server keeps it in lowercase, and signing in ignores case. No two users of the workshop share one, deactivated ones included: LOGIN_TAKEN',
    ),
  displayName: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX_LENGTH)
    .describe(
      "How MotoService names the user, on one line, such as Ivan Petrov: in work orders and logs, and beside the login in lists. It needn't be unique",
    ),
  permissionSetIds: z
    .array(ID)
    .min(1)
    .max(USER_PERMISSION_SETS_MAX)
    .describe(
      `The permission sets the user holds, as GET /permission-sets lists them: 1 to ${USER_PERMISSION_SETS_MAX}, without repeats, or VALIDATION_FAILED. The user may do whatever any of them allows. An id that names none of the workshop's sets gets PERMISSION_SET_NOT_FOUND`,
    ),
};

const temporaryPassword = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(PASSWORD_MAX_LENGTH)
  .describe(
    `A temporary password, of ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters: the user signs in with it, and must then choose their own (POST /auth/change-password). No answer carries it`,
  );

export const createUserRequest = z
  .object({ ...userFields, password: temporaryPassword, callerPassword })
  .meta({ id: 'CreateUserRequest' });

export const updateUserRequest = z
  .object({
    version,
    displayName: userFields.displayName.optional(),
    login: userFields.login.optional(),
    permissionSetIds: userFields.permissionSetIds.optional(),
    callerPassword,
  })
  .meta({ id: 'UpdateUserRequest' });

export const resetPasswordRequest = z
  .object({ version, password: temporaryPassword, callerPassword })
  .meta({ id: 'ResetPasswordRequest' });

/** What deactivating or reactivating a user takes. */
export const userStatusRequest = z
  .object({ version, callerPassword })
  .meta({ id: 'UserStatusRequest' });

const status = z
  .string()
  .describe(
    `${USER_STATUSES.join(' or ')}. A deactivated user can't sign in, and every record that names them keeps doing so. A client treats a status it doesn't know like deactivated`,
  );

/** A preset's code, or a set's own name: each set has one of them. */
const setNames = {
  preset: z
    .string()
    .nullable()
    .describe(
      `The preset the set is, such as ${PRESETS.join(', ')}, which a client names from its string catalog; null for a set the workshop made. A client shows a preset it doesn't know as a permission set in general`,
    ),
  name: z.string().nullable().describe('The name of a set the workshop made; null for a preset'),
};

export const userPermissionSet = z
  .object({ id: z.string(), ...setNames })
  .meta({ id: 'UserPermissionSet' });

const userSummaryFields = {
  id: z.string(),
  login: z.string().describe('As the server keeps it: in lowercase'),
  displayName: z.string(),
  status,
  permissionSets: z
    .array(userPermissionSet)
    .describe('The sets the user holds, in the order GET /permission-sets lists them'),
  mustChangePassword: z
    .boolean()
    .describe(
      'Whether the user still has a temporary password, such as the one the owner gave them, which they must change as they next sign in',
    ),
  lastSignInAt: z
    .number()
    .int()
    .nullable()
    .describe(
      'When the user last signed in, in epoch milliseconds: when their newest session began; null until they first sign in',
    ),
  version: z.number().int().describe('The version to send back with a change'),
};

export const userSummary = z.object(userSummaryFields).meta({ id: 'UserSummary' });

export const userSessionDevice = z
  .object({
    id: z.string(),
    kind: z.string().describe(`${DEVICE_KINDS.join(' or ')}`),
    name: z.string().describe('As the devices list names it, such as Chrome · Windows'),
  })
  .meta({ id: 'UserSessionDevice' });

export const userSession = z
  .object({
    id: z.string(),
    device: userSessionDevice,
    signedInAt: z.number().int().describe('When the user signed in, in epoch milliseconds'),
    lastSeenAt: z
      .number()
      .int()
      .describe('When the session was last used, in epoch milliseconds, to the minute or so'),
    current: z.boolean().describe('Whether it is the session that sent the request'),
  })
  .meta({ id: 'UserSession' });

/** A user's card: the summary, with their sessions. */
export const user = z
  .object({
    ...userSummaryFields,
    lastSeenAt: z
      .number()
      .int()
      .nullable()
      .describe(
        'When the user last used MotoService, in epoch milliseconds, to the minute or so; null until they first sign in',
      ),
    sessions: z
      .array(userSession)
      .describe(
        "The user's live sessions, the newest first by signedInAt: those not ended, within their time limits",
      ),
    createdAt: z.number().int().describe('When the user was added, in epoch milliseconds'),
    updatedAt: z.number().int().describe('When they last changed, in epoch milliseconds'),
  })
  .meta({ id: 'User' });

export const userListQuery = z.object({
  deactivated: z
    .enum(['true', 'false'])
    .optional()
    .describe('true lists the deactivated users alone; false, the default, the active ones'),
});

export const userList = z
  .object({
    users: z
      .array(userSummary)
      .describe(
        'The active users, or the deactivated ones, in name order: a workshop has tens at most, so the list comes whole',
      ),
  })
  .meta({ id: 'UserList' });

export const permissionSetHolder = z
  .object({ id: z.string(), displayName: z.string(), status })
  .meta({ id: 'PermissionSetHolder' });

export const permissionSet = z
  .object({
    id: z.string(),
    ...setNames,
    permissions: z
      .array(z.string())
      .describe(
        "The permission codes the set gives, such as clients.read: a preset's as the running release defines them, so that a release that adds codes extends every holder, and a set the workshop made those it was given that the running release knows. It lists the codes as given, never those they imply: the server adds those as it checks access, such as work_orders.read for work_orders.read_all",
      ),
    holders: z
      .array(permissionSetHolder)
      .describe('The users who hold the set, deactivated ones included, in name order'),
    version: z
      .number()
      .int()
      .describe('The version to send back with a change to a set the workshop made'),
  })
  .meta({ id: 'PermissionSet' });

export const permissionSetList = z
  .object({
    sets: z
      .array(permissionSet)
      .describe(
        "The sets a user can be given: the presets first, in the catalog's order, then those the workshop made, by name",
      ),
  })
  .meta({ id: 'PermissionSetList' });

export const userParams = z.object({ userId: ID });

export const userSessionParams = z.object({ userId: ID, sessionId: ID });

export type CreateUserRequest = z.infer<typeof createUserRequest>;
export type UpdateUserRequest = z.infer<typeof updateUserRequest>;
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequest>;
export type UserStatusRequest = z.infer<typeof userStatusRequest>;
export type UserPermissionSet = z.infer<typeof userPermissionSet>;
export type UserSummary = z.infer<typeof userSummary>;
export type UserSessionDevice = z.infer<typeof userSessionDevice>;
export type UserSession = z.infer<typeof userSession>;
export type User = z.infer<typeof user>;
export type UserListQuery = z.infer<typeof userListQuery>;
export type UserList = z.infer<typeof userList>;
export type PermissionSetHolder = z.infer<typeof permissionSetHolder>;
export type PermissionSet = z.infer<typeof permissionSet>;
export type PermissionSetList = z.infer<typeof permissionSetList>;
