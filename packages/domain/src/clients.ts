/** The kinds of client (spec §9.2, docs/modules/clients.md): a person or an organization. */
export const CLIENT_TYPES = ['individual', 'organization'] as const;

export type ClientType = (typeof CLIENT_TYPES)[number];

/** The longest a client's name may be. */
export const CLIENT_NAME_MAX_LENGTH = 200;

/** The longest a client's phone may be, as typed. */
export const CLIENT_PHONE_MAX_LENGTH = 100;

/** The longest a client's email may be. */
export const CLIENT_EMAIL_MAX_LENGTH = 100;

/** The longest a client's other contacts, address or notes may be. */
export const CLIENT_TEXT_MAX_LENGTH = 2000;
