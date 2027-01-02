import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_READ_MAX_LENGTH,
} from '@motoservice/domain';
import { z } from 'zod';

export const signInRequest = z
  .object({
    login: z.string().min(1).max(128).describe('The login, in any case'),
    password: z.string().min(1).max(PASSWORD_READ_MAX_LENGTH),
  })
  .meta({ id: 'SignInRequest' });

export const session = z
  .object({
    user: z
      .object({
        id: z.string(),
        login: z.string().describe('As the server keeps it: in lowercase'),
        displayName: z.string(),
      })
      // Named, since User is a user's card (users.ts).
      .meta({ id: 'SessionUser' }),
    workshop: z
      .object({
        name: z.string(),
        timezone: z
          .string()
          .describe(
            "The IANA time zone, such as Europe/Moscow, in which a client shows the workshop's times",
          ),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          // Added after the first release, so optional: a newer app still reads an older server's
          // answer, which has none.
          .optional()
          .describe(
            "The workshop's currency, as an ISO 4217 code such as RUB: every amount, such as a service's price, is in its minor units. Older servers send none, and a client then assumes RUB",
          ),
        printDetails: z
          .string()
          .nullable()
          // Added after the first release, so optional, as currency is.
          .optional()
          .describe(
            "The workshop's print details, which printed documents carry under its name: its address, phone and legal details; null when there are none. Older servers send none",
          ),
      })
      // Named, since the setup request has a workshop object of its own.
      .meta({ id: 'SessionWorkshop' })
      // Added after the first release, so optional: a newer app still reads an older server's
      // answer, which has none.
      .optional()
      .describe('The workshop signed in to; older servers send none'),
    permissions: z
      .array(z.string())
      .describe(
        'Every permission the user holds, such as scan.resolve. A client hides what the user may not do; the server checks it anyway.',
      ),
    expiresAt: z
      .number()
      .int()
      .describe(
        'When the session ends at the latest, in epoch milliseconds. It also ends after a time unused.',
      ),
    passwordChangeRequired: z
      .boolean()
      // Added after the first release, so optional: a newer app still reads an older server's
      // answer, which has none.
      .optional()
      .describe(
        'Whether the user must choose a new password before anything else: a user with the temporary password the owner gave them, as they added them or reset their password, until they choose their own (POST /auth/change-password); or the owner a new server makes with the default password, until they finish the setup (POST /setup/finish). Until then every route that is neither public nor needed to choose one, such as the session and signing out, answers PASSWORD_CHANGE_REQUIRED. Older servers send none.',
      ),
  })
  .meta({ id: 'Session' });

export const signInResult = session
  .extend({
    token: z
      .string()
      .optional()
      .describe(
        'The session token, for a client that sends its device credential in the X-Motoservice-Device header, as the app does; it sends the token back in X-Motoservice-Session. A browser gets it as a cookie instead.',
      ),
  })
  .meta({ id: 'SignInResult' });

export const changePasswordRequest = z
  .object({
    // As signing in: any password an account may have, whatever the rule for new ones becomes.
    currentPassword: z
      .string()
      .min(1)
      .max(PASSWORD_READ_MAX_LENGTH)
      .describe(
        "The caller's password as it is, such as the temporary one: WRONG_PASSWORD otherwise, and RATE_LIMITED after too many wrong ones",
      ),
    newPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH)
      .max(PASSWORD_MAX_LENGTH)
      .describe(
        `The password to sign in with from now on, of ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters. The current one again gets SAME_PASSWORD`,
      ),
  })
  .meta({ id: 'ChangePasswordRequest' });

export type SignInRequest = z.infer<typeof signInRequest>;
export type Session = z.infer<typeof session>;
export type SignInResult = z.infer<typeof signInResult>;
export type ChangePasswordRequest = z.infer<typeof changePasswordRequest>;
