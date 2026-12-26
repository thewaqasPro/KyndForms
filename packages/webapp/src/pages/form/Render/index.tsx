import { FormModel } from '@kyndform/shared-types-enums'
import i18n from 'i18next'
import { useState } from 'react'

import { getPreferredLanguage } from './utils/brower-language'
import { FormService } from '@/services'
import { useParam, useQuery } from '@/utils'

import { Async } from '@/components'
import '@/styles/render.scss'

import { Renderer } from './components/Renderer'
import './i18n'

const LANGUAGES = ['en', 'de', 'fr', 'pl', 'pt-br', 'ja', 'zh-cn', 'zh-tw']

export default function FormRender() {
  const { formId } = useParam()
  const query = useQuery()

  const [form, setForm] = useState<FormModel | null>(null)
  const [locale, setLocale] = useState<string>()

  async function fetchData() {
    const result = await FormService.publicForm(formId)

    const preferredLocale = getPreferredLanguage(
      LANGUAGES,
      result?.form?.settings?.locale || result?.settings?.locale || LANGUAGES[0]
    )
    // Otherwise the form would show up in another language first.
    await i18n.loadLanguages(preferredLocale)

    setForm(result)
    setLocale(preferredLocale)

    return true
  }

  return (
    <Async fetch={fetchData}>
      {form && (
        <div id="kyndform-render-root">
          <Renderer form={form} query={query} locale={locale!} />
        </div>
      )}
    </Async>
  )
}
