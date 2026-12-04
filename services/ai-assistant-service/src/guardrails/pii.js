/**
 * PII masking, applied to every question BEFORE it reaches the model, the logs or the audit table,
 * and again to every answer. Numbers are validated with their checksums so ordinary amounts are not masked:
 *  - card numbers: 13-19 digits passing the Luhn check        -> [CARD ****1111]
 *  - Aadhaar: 12 digits (first 2-9) passing the Verhoeff check -> [AADHAAR XXXX XXXX 1234]
 *  - other 9-18 digit numbers (bank account numbers)           -> [ACCOUNT ****0263]
 *  - Indian mobile numbers (+91 / 0 optional, starts 6-9)       -> [PHONE]
 *  - email addresses                                            -> [EMAIL]
 *  - PAN (ABCDE1234F)                                           -> [PAN]
 */

export function luhnValid(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
export function verhoeffValid(digits) {
  let c = 0;
  [...digits].reverse().forEach((ch, i) => { c = VD[c][VP[i % 8][Number(ch)]]; });
  return c === 0;
}

export function maskPII(text) {
  const found = {};
  const hit = (type) => { found[type] = (found[type] || 0) + 1; };
  let t = String(text || '');

  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => { hit('email'); return '[EMAIL]'; });
  t = t.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, () => { hit('pan'); return '[PAN]'; });
  t = t.replace(/(?:\+91[\s-]?)[6-9]\d{4}[\s-]?\d{5}\b/g, () => { hit('phone'); return '[PHONE]'; });
  // digit runs that may contain spaces or dashes between groups
  t = t.replace(/(?<![\d₹.,])\d(?:[ -]?\d){8,18}(?![\d.,]*\d)/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhnValid(d)) { hit('card'); return `[CARD ****${d.slice(-4)}]`; }
    if (d.length === 12 && /^[2-9]/.test(d) && verhoeffValid(d)) { hit('aadhaar'); return `[AADHAAR XXXX XXXX ${d.slice(-4)}]`; }
    if ((d.length === 10 && /^[6-9]/.test(d)) || (d.length === 11 && /^0[6-9]/.test(d))) { hit('phone'); return '[PHONE]'; }
    if (d.length === 12 && d.startsWith('91') && /^[6-9]/.test(d.slice(2))) { hit('phone'); return '[PHONE]'; }
    if (d.length >= 9) { hit('account_number'); return `[ACCOUNT ****${d.slice(-4)}]`; }
    return m;
  });
  return { masked: t, found, piiFound: Object.keys(found) };
}
