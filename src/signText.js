// What may be written on a sign; used by the client and, again, by the server.
export const SIGN_LINES = 4;
export const SIGN_CHARS = 15;

/** Up to 4 short lines from untrusted text or an array of lines. */
export function cleanSignLines(input) {
  const lines = Array.isArray(input) ? input : String(input ?? '').split('\n');
  const out = lines.slice(0, SIGN_LINES).map((l) => String(l ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '')
    .slice(0, SIGN_CHARS));
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return out;
}
