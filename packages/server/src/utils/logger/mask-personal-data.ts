const EMAIL = /([a-z0-9])[a-z0-9._%+-]*@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi
// "+1 604 555 0123" or "(604) 555-0123". Bare digits are left alone: they are usually IDs or times.
const PHONE = /(?:\+\d[\d\s().-]{6,}|\(\d{3}\)\s?\d{3}[\s.-]?\d{2})\d{2}\b/g
const PHONE_PROPERTY = /("[^"]*(?:phone|mobile)[^"]*"\s*:\s*")([^"]*\d)(")/gi

function maskPhone(value: string): string {
  return `***${value.replace(/\D/g, '').slice(-2)}`
}

/**
 * Hides emails and phone numbers in logs while keeping enough to recognise a record. The full
 * answers stay in the submission itself.
 */
export function maskPersonalData(text: string): string {
  return text
    .replace(EMAIL, '$1***@$2')
    .replace(PHONE_PROPERTY, (_match, start, value, end) => start + maskPhone(value) + end)
    .replace(PHONE, maskPhone)
}
