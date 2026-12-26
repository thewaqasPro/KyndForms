const FORMULA_PREFIXES = new Set(['=', '+', '-', '@'])

/** Stops spreadsheet apps from running text typed by respondents as a formula. */
export function neutralizeSpreadsheetFormula(value: string): string {
  let index = 0

  while (index < value.length) {
    const character = value[index]
    const code = character.charCodeAt(0)
    const isControlCharacter = code <= 0x1f || (code >= 0x7f && code <= 0x9f)

    if (!isControlCharacter && character.trim() !== '') {
      break
    }

    index += 1
  }

  return FORMULA_PREFIXES.has(value[index]) ? `'${value}` : value
}
