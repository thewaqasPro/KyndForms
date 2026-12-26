import { Answer, FieldKindEnum } from '@kyndform/shared-types-enums'

import parser from './answer-parser'
import { parsePlainAnswer } from './answer-to-plain'
import { escapeHtmlText } from './escape-html'

const IMAGE_EXTENSION_REGEX = /\.(jpg|jpeg|png|gif|webp|bmp)($|\?)/i

function isImageUrl(url: string): boolean {
  return IMAGE_EXTENSION_REGEX.test(url)
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function formatQuestionTitle(title: string | undefined, allAnswers?: Answer[]): string {
  if (!title) {
    return 'Question'
  }

  let text = String(title)
  let hadMention = false

  // 1. Resolve HTML mention spans: <span ... data-mention="id">...</span>
  if (text.includes('data-mention')) {
    text = text.replace(
      /<span[^>]+data-mention="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi,
      (_, fieldId) => {
        hadMention = true
        if (allAnswers && allAnswers.length > 0) {
          const found = allAnswers.find(a => a.id === fieldId)
          if (found) {
            const val = parsePlainAnswer(found, true)
            if (val && val.trim()) {
              return val.trim()
            }
          }
        }
        return ''
      }
    )
  }

  // 1b. Resolve HTML hiddenfield and variable spans
  if (text.includes('data-hiddenfield')) {
    text = text.replace(
      /<span[^>]+data-hiddenfield="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi,
      (_, fieldId) => {
        hadMention = true
        if (allAnswers && allAnswers.length > 0) {
          const found = allAnswers.find(a => a.id === fieldId)
          if (found) {
            const val = parsePlainAnswer(found, true)
            if (val && val.trim()) return val.trim()
          }
        }
        return ''
      }
    )
  }

  if (text.includes('data-variable')) {
    text = text.replace(
      /<span[^>]+data-variable="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi,
      (_, varId) => {
        hadMention = true
        if (allAnswers && allAnswers.length > 0) {
          const found = allAnswers.find(a => a.id === varId)
          if (found) {
            const val = parsePlainAnswer(found, true)
            if (val && val.trim()) return val.trim()
          }
        }
        return ''
      }
    )
  }

  // 2. Resolve plain text mentions: e.g. "@Find The Perfect Engagement Ring For Your Style"
  // When titles were serialized with { plain: true }, mentions became "@<Original Question Title>"
  if (allAnswers && allAnswers.length > 0 && text.includes('@')) {
    const sortedAnswers = [...allAnswers]
      .filter(a => a.title && a.title.trim().length > 1)
      .sort((a, b) => (b.title?.length || 0) - (a.title?.length || 0))

    for (const ans of sortedAnswers) {
      const cleanAnsTitle = ans
        .title!.replace(/&nbsp;/gi, ' ')
        .replace(/\u00a0/g, ' ')
        .replace(/<[^>]+>/g, '')
        .trim()

      if (cleanAnsTitle.length > 1) {
        const mentionPattern = new RegExp('@' + escapeRegex(cleanAnsTitle), 'gi')
        if (mentionPattern.test(text)) {
          hadMention = true
          const val = parsePlainAnswer(ans, true)
          const replacement = val && val.trim() ? val.trim() : ''
          text = text.replace(mentionPattern, replacement)
        }
      }
    }
  }

  // 3. Clean &nbsp; and \u00a0
  if (text.includes('&nbsp;') || text.includes('\u00a0')) {
    text = text.replace(/&nbsp;/gi, ' ').replace(/\u00a0/g, ' ')
  }

  // 4. If the title had a mention, clean formatting asterisks, stray tags, and leftover punctuation
  if (hadMention) {
    text = text
      .replace(/\*+/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[,.\s]+/, '')
      .trim()
  }

  return text || 'Question'
}

function extractChoiceLabels(answer: Answer): string[] {
  const choices = (answer.properties?.choices || []) as Array<{ id: string; label: string }>
  const choiceMap = new Map<string, string>()
  for (const c of choices) {
    if (c?.id) {
      choiceMap.set(c.id, c.label ?? '')
    }
  }

  const result: string[] = []

  if (Array.isArray(answer.value)) {
    for (const item of answer.value) {
      if (typeof item === 'string' && choiceMap.has(item)) {
        result.push(choiceMap.get(item)!)
      } else if (item !== undefined && item !== null && item !== '') {
        result.push(String(item))
      }
    }
  } else if (typeof answer.value === 'object' && answer.value !== null) {
    if (Array.isArray(answer.value.value)) {
      for (const item of answer.value.value) {
        if (typeof item === 'string' && choiceMap.has(item)) {
          result.push(choiceMap.get(item)!)
        } else if (item !== undefined && item !== null && item !== '') {
          result.push(String(item))
        }
      }
    }
    if (
      answer.value.other !== undefined &&
      answer.value.other !== null &&
      String(answer.value.other).trim() !== ''
    ) {
      result.push(String(answer.value.other).trim())
    }
  } else if (typeof answer.value === 'string' && answer.value.trim() !== '') {
    if (choiceMap.has(answer.value)) {
      result.push(choiceMap.get(answer.value)!)
    } else {
      result.push(answer.value)
    }
  }

  return result
}

export function answersToHtml(answers: Answer[]): string {
  if (!Array.isArray(answers) || answers.length === 0) {
    return '<p style="color: #94a3b8; font-style: italic; margin: 0;">No answers submitted.</p>'
  }

  const answered = answers.filter(answer => !isBlank(answer.value))
  const blankTitles = answers
    .filter(answer => isBlank(answer.value))
    .map(answer => formatQuestionTitle(answer.title, answers))

  const rows = answered.map(answer => {
    const title = escapeHtmlText(formatQuestionTitle(answer.title, answers))
    const valueHtml = renderAnswerHtml(answer)

    // Long content reads better below its question than squeezed into the answer column.
    if (isWide(answer)) {
      return `
<tr>
  <td colspan="2" style="${CELL_STYLE} color: #0f172a;">
    <div style="font-size: 12px; color: #64748b; margin-bottom: 2px;">${title}</div>
    ${valueHtml}
  </td>
</tr>`
    }

    return `
<tr>
  <td width="42%" valign="top" style="${CELL_STYLE} width: 42%; padding-right: 12px; font-size: 12px; color: #64748b;">
    ${title}
  </td>
  <td valign="top" style="${CELL_STYLE} color: #0f172a; word-break: break-word;">
    ${valueHtml}
  </td>
</tr>`
  })

  // One line for all skipped questions keeps notifications for long forms short.
  if (blankTitles.length > 0) {
    rows.push(`
<tr>
  <td colspan="2" style="padding: 6px 0 0; font-size: 11px; line-height: 1.4; color: #94a3b8;">
    No response (${blankTitles.length}): ${escapeHtmlText(blankTitles.join(' · '))}
  </td>
</tr>`)
  }

  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="width: 100%; border-collapse: collapse; border-spacing: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">${rows.join('')}</table>`
}

const CELL_STYLE =
  'padding: 3px 0; border-bottom: 1px solid #f1f5f9; font-size: 13px; line-height: 1.4;'

function isBlank(value: any): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.every(isBlank)
  if (value instanceof Date) return false
  if (typeof value === 'object') return Object.values(value).every(isBlank)
  return false
}

function isWide(answer: Answer): boolean {
  return (
    answer.kind === FieldKindEnum.INPUT_TABLE ||
    (typeof answer.value === 'string' &&
      answer.kind !== FieldKindEnum.SIGNATURE &&
      (answer.value.length > 120 || answer.value.trim().includes('\n')))
  )
}

function renderAnswerHtml(answer: Answer): string {
  if (answer.value === undefined || answer.value === null || answer.value === '') {
    return '<span style="color: #94a3b8; font-style: italic;">No response</span>'
  }

  try {
    switch (answer.kind) {
      case FieldKindEnum.FILE_UPLOAD: {
        const file = parser.fileUpload(answer)
        if (!file?.url || !/^https?:\/\//i.test(file.url)) {
          return `<span style="color: #0f172a;">${escapeHtmlText(file?.filename || '')}</span>`
        }

        const url = escapeHtmlText(file.url)
        const filename = escapeHtmlText(file.filename || 'Download Attachment')
        const thumbnail = isImageUrl(file.url)
          ? `<a href="${url}" target="_blank" style="text-decoration: none;"><img src="${url}" alt="${filename}" height="40" style="height: 40px; width: auto; max-width: 120px; border: 1px solid #e2e8f0; border-radius: 4px; vertical-align: middle; margin-right: 8px;" /></a>`
          : ''

        return `${thumbnail}<a href="${url}" target="_blank" style="color: #2563eb; text-decoration: none; font-weight: 500; word-break: break-all;">📎 ${filename}</a>`
      }

      case FieldKindEnum.SIGNATURE: {
        const signatureUrl =
          typeof answer.value === 'string' ? answer.value : answer.value?.url || ''
        const isSafeSignature =
          typeof signatureUrl === 'string' &&
          (/^https?:\/\//i.test(signatureUrl) || signatureUrl.startsWith('data:image/png;base64,'))
        if (!signatureUrl || !isSafeSignature) {
          return '<span style="color: #94a3b8; font-style: italic;">No signature</span>'
        }

        return `<img src="${escapeHtmlText(signatureUrl)}" alt="Signature" style="max-height: 40px; max-width: 160px; border: 1px solid #e2e8f0; border-radius: 4px; padding: 2px 6px; background-color: #ffffff; vertical-align: middle;" />`
      }

      case FieldKindEnum.EMAIL: {
        const email = String(answer.value).trim()
        return `<a href="mailto:${escapeHtmlText(email)}" style="color: #2563eb; text-decoration: none; font-weight: 500;">${escapeHtmlText(email)}</a>`
      }

      case FieldKindEnum.PHONE_NUMBER: {
        const phone = String(answer.value).trim()
        return `<a href="tel:${escapeHtmlText(phone)}" style="color: #2563eb; text-decoration: none; font-weight: 500;">${escapeHtmlText(phone)}</a>`
      }

      case FieldKindEnum.URL: {
        const url = String(answer.value).trim()
        const isSafeScheme = /^https?:\/\//i.test(url)
        if (!isSafeScheme) {
          return `<span style="color: #0f172a; word-break: break-all;">${escapeHtmlText(url)}</span>`
        }
        return `<a href="${escapeHtmlText(url)}" target="_blank" style="color: #2563eb; text-decoration: underline; word-break: break-all;">${escapeHtmlText(url)}</a>`
      }

      case FieldKindEnum.FULL_NAME: {
        const name = parser.fullName(answer)
        const full =
          `${name.firstName || ''} ${name.lastName || ''}`.trim() || String(answer.value || '')
        return `<span style="font-weight: 500; color: #0f172a;">${escapeHtmlText(full)}</span>`
      }

      case FieldKindEnum.MULTIPLE_CHOICE:
      case FieldKindEnum.PICTURE_CHOICE: {
        const choices = extractChoiceLabels(answer)

        if (choices.length > 0) {
          const badges = choices
            .map(
              c =>
                `<span style="display: inline-block; padding: 0 8px; margin: 1px 4px 1px 0; background-color: #f1f5f9; color: #334155; border-radius: 9999px; font-size: 12px; font-weight: 500; border: 1px solid #e2e8f0;">${escapeHtmlText(c)}</span>`
            )
            .join('')
          return badges
        }
        return escapeHtmlText(String(answer.value ?? ''))
      }

      case FieldKindEnum.YES_NO:
      case FieldKindEnum.LEGAL_TERMS: {
        const isYes =
          answer.value === true ||
          answer.value === 'true' ||
          answer.value === 'Yes' ||
          answer.value === 1 ||
          answer.value === '1'
        const label = isYes ? '✓ Yes' : '✗ No'
        const bg = isYes ? '#dcfce7' : '#fee2e2'
        const color = isYes ? '#166534' : '#991b1b'

        return `<span style="display: inline-block; padding: 0 8px; background-color: ${bg}; color: ${color}; border-radius: 9999px; font-size: 12px; font-weight: 600;">${label}</span>`
      }

      case FieldKindEnum.RATING:
      case FieldKindEnum.OPINION_SCALE: {
        const rating = parser.rating(answer)
        return `<span style="display: inline-block; padding: 0 8px; background-color: #fef3c7; color: #92400e; border-radius: 4px; font-weight: 600; font-size: 12px;">★ ${escapeHtmlText(String(rating))}</span>`
      }

      case FieldKindEnum.LONG_TEXT: {
        const text = String(answer.value).trim()
        return `<div style="white-space: pre-wrap; color: #334155;">${escapeHtmlText(text)}</div>`
      }

      case FieldKindEnum.ADDRESS: {
        const addr = parser.address(answer)
        return `<span style="color: #0f172a;">${escapeHtmlText(addr)}</span>`
      }

      case FieldKindEnum.DATE_RANGE: {
        const range = parser.dateRange(answer)
        return `<span style="color: #0f172a; font-weight: 500;">${escapeHtmlText(range)}</span>`
      }

      case FieldKindEnum.INPUT_TABLE: {
        const tableStr = parser.inputTable(answer)
        return `<pre style="font-family: inherit; margin: 0; white-space: pre-wrap; font-size: 13px; color: #334155;">${escapeHtmlText(tableStr)}</pre>`
      }

      case FieldKindEnum.PAYMENT: {
        const p = parser.payment(answer)
        return `<span style="display: inline-block; padding: 0 8px; background-color: #dcfce7; color: #166534; border-radius: 4px; font-weight: 600; font-size: 12px;">💳 ${escapeHtmlText(p)}</span>`
      }

      default: {
        if (Array.isArray(answer.value)) {
          return escapeHtmlText(answer.value.join(', '))
        }
        if (typeof answer.value === 'object') {
          return escapeHtmlText(
            Object.entries(answer.value)
              .map(([k, v]) => `${k}: ${v}`)
              .join(', ')
          )
        }
        if (typeof answer.value === 'boolean') {
          return answer.value ? 'Yes' : 'No'
        }
        return escapeHtmlText(String(answer.value ?? ''))
      }
    }
  } catch (_) {
    return escapeHtmlText(
      typeof answer.value === 'object' ? JSON.stringify(answer.value) : String(answer.value)
    )
  }
}
