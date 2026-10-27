/**
 * Pakistani mobile numbers -> E.164 (the format the users table requires).
 * Accepts 03XXXXXXXXX, 3XXXXXXXXX is NOT accepted, +923XXXXXXXXX, 923XXXXXXXXX and 00923XXXXXXXXX.
 * Landline numbers are rejected: login codes are sent over WhatsApp.
 */
export function normalizePkPhone(input: string): string | null {
  const digits = input.replace(/[\s\-().]/g, '');
  let m = /^\+92(3\d{9})$/.exec(digits) ?? /^0092(3\d{9})$/.exec(digits) ?? /^92(3\d{9})$/.exec(digits);
  if (m) return `+92${m[1]}`;
  m = /^0(3\d{9})$/.exec(digits);
  if (m) return `+92${m[1]}`;
  return null;
}
