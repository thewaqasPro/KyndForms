import { locales } from '@kyndform/form-renderer'
import i18n, { BackendModule } from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import { initReactI18next } from 'react-i18next'

import { LOCALE_COOKIE_NAME } from '@/consts'
import en from '@/locales/en.json'

type Translation = Record<string, unknown>

// English is the fallback for every language. The others are only downloaded by those who use them.
const LOADERS: Record<string, () => Promise<{ default: Translation }>> = {
  de: () => import('@/locales/de.json'),
  fr: () => import('@/locales/fr.json'),
  it: () => import('@/locales/it.json'),
  ja: () => import('@/locales/ja.json'),
  pl: () => import('@/locales/pl.json'),
  'pt-br': () => import('@/locales/pt-br.json'),
  'zh-cn': () => import('@/locales/zh-cn.json'),
  'zh-tw': () => import('@/locales/zh-tw.json')
}

function withFormTexts(lng: string, translation: Translation) {
  return { ...translation, ...(locales as Record<string, Any>)[lng]?.translation }
}

const backend: BackendModule = {
  type: 'backend',
  init: () => undefined,
  read: (lng, _namespace, callback) => {
    const load = LOADERS[lng]

    if (!load) {
      return callback(new Error(`Unknown language: ${lng}`), null)
    }

    load().then(
      module => callback(null, withFormTexts(lng, module.default)),
      error => callback(error, null)
    )
  }
}

const SUPPORTED_LNGS = ['en', ...Object.keys(LOADERS)]
export const DEFAULT_LNG = 'en'

/** Resolves once the texts of the visitor's language are loaded. */
export const i18nReady = i18n
  .use(backend)
  .use(initReactI18next)
  .use(LanguageDetector)
  .init({
    lowerCaseLng: true,
    resources: { en: { translation: withFormTexts('en', en) } },
    partialBundledLanguages: true,
    maxRetries: 1,
    fallbackLng: {
      default: [DEFAULT_LNG],
      zh: ['zh-cn']
    },
    supportedLngs: SUPPORTED_LNGS,
    interpolation: {
      escapeValue: false
    },
    react: {
      useSuspense: false,
      transSupportBasicHtmlNodes: true,
      transKeepBasicHtmlNodesFor: ['br', 'strong', 'b', 'i', 'a']
    },
    detection: {
      order: ['cookie', 'navigator'],
      caches: ['cookie'],
      lookupCookie: LOCALE_COOKIE_NAME,
      convertDetectedLanguage: (lng: string) => {
        const lowerLng = lng.toLowerCase()

        return (
          SUPPORTED_LNGS.find(l => lowerLng.startsWith(l) || l.startsWith(lowerLng)) || DEFAULT_LNG
        )
      }
    }
  })

export default i18n
