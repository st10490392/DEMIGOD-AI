import { randomInt } from 'node:crypto';
import { hmac } from '../util';

// Licence key format: DMG-XXXXX-XXXXX-XXXXX-XXXXX (Crockford base32, 100 bits of entropy).
// Keys are shown once at issue time; the server stores only an HMAC-SHA256 digest
// keyed with LICENCE_KEY_PEPPER, plus the last 4 characters as a display hint.

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PREFIX = 'DMG';

export function generateLicenceKey(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let s = '';
    for (let i = 0; i < 5; i++) s += ALPHABET[randomInt(ALPHABET.length)];
    groups.push(s);
  }
  return `${PREFIX}-${groups.join('-')}`;
}

/** Normalises user input (case, spaces, dashes, look-alike characters). Returns null when malformed. */
export function normaliseLicenceKey(input: string): string | null {
  let s = input.toUpperCase().replace(/[\s-]/g, '');
  if (s.startsWith(PREFIX)) s = s.slice(PREFIX.length);
  s = s.replace(/[IL]/g, '1').replace(/O/g, '0');
  if (s.length !== 20) return null;
  for (const ch of s) if (!ALPHABET.includes(ch)) return null;
  return s;
}

export function hashLicenceKey(pepper: string, normalised: string): string {
  return hmac(pepper, `licence:${normalised}`);
}

export const licenceKeyHint = (normalised: string): string => normalised.slice(-4);
