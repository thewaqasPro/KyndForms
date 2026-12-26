const ALLOWED_TAGS = new Set(
  'a b br div em h1 h2 h3 h4 hr i img li ol p pre span strong table tbody td th thead tr u ul'.split(
    ' '
  )
)
const VOID_TAGS = new Set(['br', 'hr', 'img'])
const ALLOWED_ATTRIBUTES = new Set(
  'align alt border cellpadding cellspacing colspan height href role rowspan src style target valign width'.split(
    ' '
  )
)
const UNSAFE_STYLE = /url\s*\(|expression|javascript|@import|behavior|position\s*:|[\\<>]/i
const SAFE_LINK = /^(?:https?:\/\/|mailto:|tel:)/i
const SAFE_IMAGE = /^(?:https?:\/\/|data:image\/png;base64,)/i
const TOKENS = /<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|</gi
const ATTRIBUTES = /([a-z][a-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi

function sanitizeAttributes(source: string): Map<string, string> {
  const result = new Map<string, string>()

  for (const [, rawName, double, single, bare] of source.matchAll(ATTRIBUTES)) {
    const name = rawName.toLowerCase()
    const value = (double ?? single ?? bare ?? '').trim()

    if (
      !ALLOWED_ATTRIBUTES.has(name) ||
      (name === 'style' && UNSAFE_STYLE.test(value)) ||
      (name === 'href' && !SAFE_LINK.test(value)) ||
      (name === 'src' && !SAFE_IMAGE.test(value))
    ) {
      continue
    }

    result.set(name, value.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
  }

  return result
}

/**
 * Second line of defence for submission content in emails. Answers are escaped when they are
 * rendered, so this only has to keep the markup we generate and drop everything else.
 */
export function sanitizeEmailHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|iframe|object|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(TOKENS, (_match, closing, rawTag, rawAttributes) => {
      if (!rawTag) return '&lt;'

      const tag = rawTag.toLowerCase()
      if (!ALLOWED_TAGS.has(tag)) return ''
      if (closing) return VOID_TAGS.has(tag) ? '' : `</${tag}>`

      const attributes = sanitizeAttributes(rawAttributes)
      if (tag === 'img' && !attributes.has('src')) return ''

      const text = Array.from(attributes, ([name, value]) => ` ${name}="${value}"`).join('')
      return `<${tag}${text}${VOID_TAGS.has(tag) ? ' /' : ''}>`
    })
}
