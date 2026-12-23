import { createHash, randomBytes } from 'node:crypto';

// Random tokens that stand in for a person: session cookies, invite links and
// the Done and Snooze buttons on ntfy reminders. The database keeps only their
// SHA-256, so a copy of the database can't be used to sign in or press a button.

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** A URL-safe random token, 32 bytes (256 bits) unless asked otherwise. */
export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
