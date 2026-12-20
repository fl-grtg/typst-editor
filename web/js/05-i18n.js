// --- i18n: t(key, params) over the embedded i18n-data JSON (see web/build.py) ---
// Embedded shape: {"<lang>":{"<area>":{...}}}. Priority: URL, settings, browser.
// Missing web/i18n/ builds without the tag: t() then falls back to en, then key.
// NOTE: params are substituted raw — only pass them into innerHTML with
// trusted (dict/authored) values, never with user data (XSS).
const I18N_DATA = (() => {
  try {
    const raw = (document.getElementById('i18n-data') || {}).textContent || ''
    return raw ? JSON.parse(raw) : {}
  } catch (e) { return {} }
})()
const LANG_KEY = 'typst_lang'
const uiLanguages = Object.keys(I18N_DATA)
let langCur = (() => {
  try {
    const q = new URLSearchParams(location.search).get('lang')
    if (uiLanguages.includes(q)) return q
  } catch (e) {}
  try {
    const saved = localStorage.getItem(LANG_KEY)
    if (uiLanguages.includes(saved)) return saved
  } catch (e) {}
  try {
    const browser = navigator.language.toLowerCase().split('-')[0]
    if (uiLanguages.includes(browser)) return browser
  } catch (e) {}
  return 'en'
})()
function t(key, params, language = langCur) {
  const parts = String(key).split('.')
  const get = lang => {
    let node = I18N_DATA[lang]
    if (!node) return undefined
    for (const p of parts) {
      if (node && typeof node === 'object' && Object.prototype.hasOwnProperty.call(node, p)) node = node[p]
      else return undefined
    }
    return typeof node === 'string' ? node : undefined
  }
  let s = get(language)
  if (s === undefined) s = get('en')
  if (s === undefined) return String(key)
  if (params) for (const [k, v] of Object.entries(params)) s = s.split('{' + k + '}').join(String(v))
  return s
}
function applyI18n() {
  try { document.documentElement.lang = langCur } catch (e) {}
  try {
    document.querySelectorAll('[data-i18n]').forEach(n => {
      if (n.id === 'title' && !n.classList.contains('is-empty')) return // only the welcome title is translatable
      n.textContent = t(n.getAttribute('data-i18n'))
    })
    document.querySelectorAll('[data-i18n-html]').forEach(n => { n.innerHTML = t(n.getAttribute('data-i18n-html')) })
    document.querySelectorAll('[data-i18n-ph]').forEach(n => n.setAttribute('placeholder', t(n.getAttribute('data-i18n-ph'))))
    document.querySelectorAll('[data-i18n-title]').forEach(n => n.setAttribute('title', t(n.getAttribute('data-i18n-title'))))
    document.querySelectorAll('[data-i18n-aria]').forEach(n => n.setAttribute('aria-label', t(n.getAttribute('data-i18n-aria'))))
  } catch (e) {}
}
window.t = t
window.I18N_LANG = langCur
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyI18n)
else applyI18n()
