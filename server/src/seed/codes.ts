import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

// No I, O, 0 or 1: easy to misread when typed from a WhatsApp message. 32 symbols x 8 = about 1.1e12 codes.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

/** Returns a code like "K7QM-2XPD". The plain code is shown once and never stored. */
export function generateLoginCode(): string {
  let raw = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) raw += ALPHABET[randomInt(ALPHABET.length)]!;
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Upper-case and drop spaces/hyphens, so "k7qm 2xpd" and "K7QM-2XPD" are the same code. */
export function normalizeLoginCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

export function isWellFormedLoginCode(input: string): boolean {
  return new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`).test(normalizeLoginCode(input));
}

/**
 * HMAC-SHA256 with a server-side secret (the pepper, kept in the environment, never in the database).
 * A leaked database alone therefore cannot be used to guess codes offline. The user id is part of the
 * input, so a code only works for the user it was issued to.
 */
export function hashLoginCode(pepper: string, userId: string, code: string): string {
  if (pepper.length < 32) throw new Error('LOGIN_CODE_PEPPER must be at least 32 characters');
  return createHmac('sha256', pepper).update(`${userId}:${normalizeLoginCode(code)}`).digest('hex');
}

export function verifyLoginCode(pepper: string, userId: string, code: string, storedHash: string): boolean {
  const a = Buffer.from(hashLoginCode(pepper, userId, code), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function loginCodeMessage(opts: { name: string; schoolName: string; code: string; days: number }): string {
  return [
    `Hello ${opts.name},`,
    `Your login code for the ${opts.schoolName} ASAP! van tracking app is: ${opts.code}`,
    `It is valid for ${opts.days} days and can be used only once. Open the app and enter your mobile number and this code.`,
  ].join('\n');
}

/** Click-to-chat link: opens WhatsApp with the message ready; the admin only presses Send. */
export function whatsappLink(phoneE164: string, message: string): string {
  return `https://wa.me/${phoneE164.replace(/^\+/, '')}?text=${encodeURIComponent(message)}`;
}
