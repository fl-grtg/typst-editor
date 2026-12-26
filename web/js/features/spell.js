// --- Account-wide spelling preference; browser dictionaries supply the underlines. ---
// The picker lives in Settings, not the toolbar: underlines come from the browser dictionary.
const SPELL_OPTS = [
  ['auto', 'editor.spellAuto'], ['de', 'editor.spellGerman'], ['en', 'editor.spellEnglish'],
  ['es', 'editor.spellSpanish'], ['fr', 'editor.spellFrench'], ['it', 'editor.spellItalian'],
  ['nl', 'editor.spellDutch'], ['pl', 'editor.spellPolish'], ['off', 'editor.spellOff']
]
const spellStored = () => {
  if (!user) return 'auto'
  try { const value = localStorage.getItem('typst_spell_user_' + user); return SPELL_OPTS.some(o => o[0] === value) ? value : 'auto' } catch (e) { return 'auto' }
}
function loadSpell(value, who = user) {
  if (who !== user) return // response was in flight across logout/login: not this user's preference anymore
  try { localStorage.setItem('typst_spell_user_' + who, value || 'auto') } catch (e) {}
  applySpell()
}
function spellLanguage(state) {
  const text = n => state.sliceDoc(n.from, n.to)
  for (let n = CMV.syntaxTree(state).topNode.firstChild; n && n.from < 4096; n = n.nextSibling) {
    if (n.name !== 'SetRule' || text(n.getChild('Ident') || n) !== 'text') continue
    for (const arg of n.getChild('Args')?.getChildren('Named') || []) {
      const lang = text(arg).match(/^lang\s*:\s*"([a-z]{2,3})"$/i)
      if (lang) return lang[1].toLowerCase()
    }
  }
}
function spellAttrs(v, on) {
  const attrs = { spellcheck: on ? 'true' : 'false', autocorrect: on ? 'on' : 'off', writingsuggestions: on ? 'true' : 'false', 'data-lt-active': on ? 'true' : 'false' }
  if (!on) return EditorView.contentAttributes.of(attrs)
  return [spellCode, EditorView.contentAttributes.compute(['doc'], state => {
    const lang = v === 'auto' ? spellLanguage(state) : v
    return lang ? { ...attrs, lang } : attrs
  })]
}
let spellOffAttrs = null // off: LanguageTool restores spellcheck="true" when it detaches; enforce ours after it
const spellDomObs = new MutationObserver(() => {
  if (!spellOffAttrs) return
  const dom = cm.contentDOM
  for (const [name, value] of Object.entries(spellOffAttrs)) {
    if (value === null) { if (dom.hasAttribute(name)) dom.removeAttribute(name) }
    else if (dom.getAttribute(name) !== value) dom.setAttribute(name, value)
  }
})
spellDomObs.observe(cm.contentDOM, { attributes: true, attributeFilter: ['spellcheck', 'autocorrect', 'writingsuggestions', 'data-lt-active', 'lang'] })
function applySpell() { // the account preference applies to each text editor
  const v = spellStored(), on = v !== 'off' && /\.typ$/i.test(tplName || tabName(activeFile))
  spellOffAttrs = on ? null : { spellcheck: 'false', autocorrect: 'off', writingsuggestions: 'false', 'data-lt-active': 'false', lang: null }
  cm.dispatch({ effects: spellComp.reconfigure(spellAttrs(v, on)) })
  const sel = $('spellSel')
  if (sel && sel.value !== v) sel.setValue(v)
}
function spellSettingsSec() { // account preference
  const sec = document.createElement('div'); sec.className = 'sec'
  const row = document.createElement('div'); row.className = 'row settingRow'
  const lab = document.createElement('label'); lab.textContent = t('editor.spell'); lab.setAttribute('for', 'spellSel')
  const options = SPELL_OPTS.map(([v, key]) => [v, t(key)])
  const sel = settingPicker(lab.textContent, spellStored(), options, async value => {
    const who = user; sel.disabled = true
    try { const result = await api('POST', '/api/me/preferences', { spell_language: value }); loadSpell(result.spell_language, who) }
    catch (e) { sel.setValue(spellStored()); toast(e.message) } finally { sel.disabled = false }
  })
  sel.id = 'spellSel'
  row.append(lab, sel)
  const note = el('p', 'spellNote', t('editor.spellGrammar') + ' '), link = el('a', null, 'LanguageTool') // checks in the browser, the editor already works with it
  link.href = 'https://languagetool.org/'; link.target = '_blank'; link.rel = 'noopener'
  note.append(link)
  sec.append(row, note)
  return sec
}
new MutationObserver(applySpell).observe($('title'), { childList: true, characterData: true, subtree: true })
applySpell()

addEventListener('storage', e => { if (e.key === 'typst_spell_user_' + user) applySpell() })
