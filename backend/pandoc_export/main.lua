-- Our Pandoc filter for the Word and LaTeX export (backend/convert_export.py). The input is Typst's HTML with the marks
-- of prelude.typ. Reads input.json, writes issues.json, takes pictures only from figures/, all in the working folder.
--
-- Every number and every reference has the text Typst gave it. In LaTeX they are live commands wherever LaTeX can
-- be told the same number, otherwise links with that text. All text from the document goes through Pandoc's
-- writers, which escape it; raw LaTeX and Word code here only ever contains ids passed through safe() or keep().
local str = pandoc.utils.stringify
local tex = FORMAT:match('latex') ~= nil

local f = assert(io.open('input.json', 'rb'))
local input = pandoc.json.decode(f:read('a'), false); f:close()
local issues = {}
local function issue(code) issues[code] = (issues[code] or 0) + 1 end

local function attr(x, name) return x.attributes[name] or x.attributes['data-' .. name] or '' end
local function is(x, name) return (x.t == 'Div' or x.t == 'Span') and x.classes:includes(input.mark .. name) end
local function raw(s) return pandoc.RawInline('latex', s) end
local function rawblock(s) return pandoc.RawBlock('latex', s) end

-- For convert_check.py: text that the file does not contain because LaTeX or Word prints it, or that stands there twice.
local printed = {text = {}, math = {}}
local function record(x)
  if type(x) == 'string' then x = pandoc.Str(x) end
  local kind = pandoc.utils.type(x)
  local function text(e) table.insert(printed.text, e.text) end
  pandoc.Div(kind == 'Inline' and {pandoc.Plain{x}} or kind == 'Inlines' and {pandoc.Plain(x)} or x):walk{Str = text, Code = text, CodeBlock = text, Math = function(m) table.insert(printed.math, m.text) end}
end

-- LaTeX's font for text does not have every sign of the document: these come from the font for formulas.
local function signs(inlines)
  if not next(input.signs) then return inlines end
  return inlines:walk{Str = function(s)
    local out, from, changed = pandoc.Inlines{}, 1, false
    for at, code in utf8.codes(s.text) do
      local c = utf8.char(code)
      if input.signs[c] then
        changed = true
        if at > from then out:insert(pandoc.Str(s.text:sub(from, at - 1))) end
        out:insert(pandoc.Math('InlineMath', input.signs[c])); from = at + #c
      end
    end
    if not changed then return end
    record(s)
    if from <= #s.text then out:insert(pandoc.Str(s.text:sub(from))) end
    return out
  end}
end
-- The package of Pandoc for lines under and through the text fails at citations, formulas, notes and lines in lines.
local function lines(x, inside)
  local function drawn(command) return function(u)
    local out, open, close = pandoc.Inlines{}, raw('\\' .. command .. '{'), raw('}')
    local list, done = lines(u.content, true), true
    for _, i in ipairs(list) do
      local notes = pandoc.Inlines{}
      i = pandoc.Inlines{i}:walk{Note = function(n) notes:insert(n); return {} end}
      if #i > 0 then
        if done then out:insert(open); done = false end
        out:extend((i[1].t == 'Str' or i[1].t == 'Space') and i or pandoc.Inlines{raw('{')} .. i .. {raw('}')})
      end
      if #notes > 0 and not done then out:insert(close); done = true end
      out:extend(notes)
    end
    if not done then out:insert(close) end
    return inside and pandoc.Span(out) or out, false
  end end
  return x:walk{traverse = 'topdown', Underline = drawn('uline'), Strikeout = drawn('sout')}
end
local function escaped(inlines) return (pandoc.write(pandoc.Pandoc{pandoc.Plain(inlines)}, 'latex'):gsub('%s+$', '')) end
local function latex(inlines) return escaped(signs(lines(pandoc.Inlines(inlines)))) end
local function flat(s) return (s:gsub('\194\160', ' '):gsub('%s+', ' '):gsub('^ ', ''):gsub(' $', '')) end
local function bare(number) return (flat(number):gsub('^[%(%[]', ''):gsub('[%.%):%]]+$', '')) end -- as references show it
local function escape(s) return (s:gsub('%p', '%%%0')) end

-- Ids become plain letters, so that they are safe in every command. The label of the document stays readable.
local names, taken = {}, {}
local function safe(id)
  if id == '' then return '' end
  if not names[id] then
    local base = id:gsub('[^%w:%.%-]', '-')
    local name, n = base, 1
    while taken[name] do n = n + 1; name = base .. '-' .. n end
    names[id], taken[name] = name, true
  end
  return names[id]
end

-- The index of prelude.typ: id -> {kind, id, level, text, number}
local index = {}
local numbered = {}  -- ids whose number LaTeX prints itself -> that number
local function read_index(blocks)
  return blocks:filter(function(b)
    if not is(b, 'entry') then return true end
    local link; b:walk{Link = function(l) link = l end}
    if link then
      local id, label = link.target:sub(2), attr(b, 'label')
      if label ~= '' and not names[id] and not taken[label] then
        local name = label:gsub('[^%w:%.%-]', '-')
        if not taken[name] then names[id], taken[name] = name, true end
      end
      local number = flat(str(link))
      -- A template can write a heading by a second one without a number: the first one counts.
      if not index[id] or index[id].number == '' then index[id] = {kind = attr(b, 'kind'), id = id, level = tonumber(attr(b, 'level')) or 1, unlisted = attr(b, 'outlined') == 'false', text = attr(b, 'text'), number = number} end
    end
    return false
  end)
end

-- Remove the first n bytes of the text of an inline list, then the space after them.
local function drop(list, n)
  while #list > 0 do
    local x = list[1]
    if x.t == 'Space' or x.t == 'SoftBreak' or x.t == 'LineBreak' then n = math.max(n - 1, 0); list:remove(1)
    elseif n <= 0 then return
    elseif x.t == 'Str' then
      if #x.text > n then x.text = x.text:sub(n + 1); list[1] = x; return end
      n = n - #x.text; list:remove(1)
    elseif x.content then
      local size = #str(x)
      if size > n then local c = x.content; drop(c, n); x.content = c; list[1] = x; return end
      n = n - size; list:remove(1)
    else return end
  end
end

-- Remove what stands before the last bytes of the text, counted as flat() shows it: a "~" there is two bytes in the list.
local function keep_last(list, full, bytes)
  local n = 0
  while n < #full and #flat(full:sub(n + 1)) > bytes do n = n + 1 end
  drop(list, n)
end

local function inlines_of(b)
  if b.t == 'Span' then return b.content end
  if b.t == 'Div' then
    return pandoc.utils.blocks_to_inlines(b.content:filter(function(x) return x.t ~= 'HorizontalRule' end), {pandoc.LineBreak()})
  end
  return b.content and b.t ~= 'BulletList' and b.t ~= 'OrderedList' and b.content or pandoc.Inlines{}
end

local function styled(name, inlines)
  local div = pandoc.Div({pandoc.Para(inlines)}); div.attributes['custom-style'] = name
  return div
end

-- Formulas ----------------------------------------------------------------------------------------

-- All that Pandoc writes into a formula. Whatever else is there did not come from its reader of MathML.
local COMMANDS, ENVIRONMENTS = {}, {}
for name in ([[
Bbbk Big Bigg Biggl Biggr Bigl Bigr Bumpeq Cap Cup Delta Diamond Doteq Downarrow Finv Game Gamma Im Join Lambda Leftarrow Leftrightarrow Lleftarrow Longleftarrow Longleftrightarrow
Longrightarrow Lsh Omega Phi Pi Pr Psi Re Rightarrow Rrightarrow Rsh Sigma Subset Supset Theta Uparrow Updownarrow Upsilon Vdash Vvdash Xi acute aleph alpha amalg angle approx approxeq
arccos arcsin arctan arg ast asymp backepsilon backprime backsim backsimeq backslash bar barwedge bcancel because beta beth between big bigcap bigcup bigg biggl biggr bigl bigodot bigoplus
bigotimes bigr bigsqcup bigstar bigtriangledown bigtriangleup biguplus bigvee bigwedge binom blacklozenge blacksquare bot bowtie boxdot boxed boxminus boxplus boxtimes breve bullet bumpeq
cancel cap cdot cdots centerdot check chi circ circeq circlearrowleft circlearrowright circledast circledcirc circleddash clubsuit complement cong coprod cos cosh cot coth csc cup
curlyeqprec curlyeqsucc curlyvee curlywedge curvearrowleft curvearrowright dagger daleth dashv ddagger ddddot dddot ddot ddots deg delta det dfrac diamond diamondsuit digamma dim div
divideontimes dot doteq dotplus doublebarwedge downarrow downdownarrows downharpoonleft downharpoonright ell enspace epsilon eqcirc eqsim eqslantgtr eqslantless equiv eta eth exists exp
fallingdotseq flat forall frac frown gamma gcd genfrac geq geqq geqslant gg ggg gimel gnapprox gneq gneqq gnsim grave gtrapprox gtrdot gtreqless gtreqqless gtrless gtrsim hat heartsuit hom
hookleftarrow hookrightarrow hslash hspace iiiint iiint iint imath in inf infty injlim int intercal iota jmath kappa ker lambda land langle lbrack lceil ldots left leftarrow leftarrowtail
leftharpoondown leftharpoonup leftleftarrows leftrightarrow leftrightarrows leftrightharpoons leftrightsquigarrow leftthreetimes leq leqq leqslant lessapprox lessdot lesseqgtr lesseqqgtr
lessgtr lesssim lfloor lg lgroup lhd lim liminf limits limsup ll lll ln lnapprox lneq lneqq lnsim log longleftarrow longleftrightarrow longmapsto longrightarrow looparrowleft looparrowright
lozenge ltimes mapsto mathbb mathbf mathbin mathcal mathfrak mathit mathop mathrel mathring mathrm mathsf mathtt max measuredangle mid middle min models mp mspace mu multimap nLeftarrow
nLeftrightarrow nRightarrow nVDash nVdash nabla natural ncong nearrow neg neq nexists ngeq ngtr ni nleftarrow nleftrightarrow nleq nless nmid not notin nparallel nprec npreceq nrightarrow
nsim nsubseteq nsucc nsucceq nsupseteq ntriangleleft ntrianglelefteq ntriangleright ntrianglerighteq nu nvDash nvdash nwarrow odot oint omega ominus operatorname oplus oslash otimes
overbrace overbracket overleftarrow overleftrightarrow overline overrightarrow overset parallel partial perp phantom phi pi pitchfork pm pounds prec precapprox preccurlyeq preceq precnapprox
precnsim precsim prime prod projlim propto psi qquad quad rangle rbrack rceil rfloor rgroup rhd rho right rightarrow rightarrowtail rightharpoondown rightharpoonup rightleftarrows
rightleftharpoons rightrightarrows rightsquigarrow rightthreetimes risingdotseq rtimes searrow sec setminus sharp sigma sim simeq sin sinh slash smallsetminus smile spadesuit sphericalangle
sqcap sqcup sqrt sqsubseteq sqsupseteq square star subset subseteq subseteqq subsetneq subsetneqq substack succ succapprox succcurlyeq succeq succnapprox succnsim succsim sum sup supset
supseteq supseteqq supsetneq supsetneqq swarrow tan tanh tau text textasciicircum textasciitilde textbackslash textbf textit textsf texttt tfrac therefore theta tilde times top triangledown
triangleleft trianglelefteq triangleq triangleright trianglerighteq twoheadleftarrow twoheadrightarrow underbar underbrace underbracket underleftarrow underline underrightarrow underset
uparrow updownarrow upharpoonleft upharpoonright uplus upsilon upuparrows vDash varepsilon varkappa varnothing varphi varpi varrho varsigma vartheta vartriangle vartriangleleft
vartriangleright vdash vdots vec vee veebar widehat widetilde wp wr xcancel xi xleftarrow xrightarrow zeta
]]):gmatch('%a+') do COMMANDS[name] = true end
for name in ('matrix pmatrix bmatrix Bmatrix vmatrix Vmatrix cases aligned array'):gmatch('%a+') do ENVIRONMENTS[name] = true end
local function harmless(s)
  local at, braces, envs = 1, 0, 0
  while true do
    at = s:find('[\\{}&%%#$^]', at)
    if not at then return braces == 0 and envs == 0 end
    local sign, name = s:sub(at, at), s:match('^\\(%a+)', at)
    if name == 'begin' or name == 'end' then
      if not ENVIRONMENTS[s:match('^{(%a+)}', at + #name + 1)] then return false end
      envs = envs + (name == 'begin' and 1 or -1)
    elseif name and not COMMANDS[name] or sign == '\\' and not name and not s:match('^[ {}|;:,!%%$_#&\\]', at + 1)
      or sign == '&' and envs == 0 or sign:match('[%%#$]') or s:match('^%^%^', at) then return false end
    braces = braces + (sign == '{' and 1 or sign == '}' and -1 or 0)
    if braces < 0 or envs < 0 then return false end
    at = at + (name and #name + 1 or sign == '\\' and 2 or 1)
  end
end
local SIGNED = {['\238\128\129'] = '\\overline', ['\238\128\130'] = '\\underline', ['\238\128\131'] = '\\cancel'} -- see prelude.typ
local function formula(m)
  local s = m.text
  if not harmless(s) then issue('formula'); return pandoc.Str(s) end
  s = s:gsub('[_^]{}', '')  -- Word shows empty boxes for them
  for sign, command in pairs(SIGNED) do
    local n
    repeat s, n = s:gsub('\\underset{\\text{' .. sign .. '}}(%b{})', function(body) return command .. body end) until n == 0
  end
  if tex then
    -- x'' is a power itself and an error beside another one
    s = s:gsub("('+)(_?%b{})%^(%b{})", function(q, low, high) return low:sub(1, 1) == '_' and '{}' .. low .. '^{' .. q .. high:sub(2) or nil end)
    s = s:gsub("('+)%^(%b{})", function(q, high) return '{}^{' .. q .. high:sub(2) end)
    for _, sign in ipairs{'|', '\\Join'} do s = s:gsub(sign .. '\\limits', '\\mathop{' .. sign .. '}\\limits') end
    -- LaTeX's fonts for letters in formulas have no Greek
    s = s:gsub('\\math(%a%a+){([^{}]*)}', function(font, letter)
      local greek = input.greek[letter] or letter:match('^\\%a+$')
      return greek and (font == 'bf' and '\\boldsymbol{' .. greek .. '}' or '{' .. greek .. '}')
    end)
    -- Outside of \text: letters with accents are missing in the font.
    local out, at = {}, 1
    while at <= #s do
      local from, to = s:find('\\text%b{}', at)
      out[#out + 1] = s:sub(at, (from or #s + 1) - 1):gsub('\195[\128-\191]', function(c) return c ~= '\195\151' and c ~= '\195\183' and '\\text{' .. c .. '}' or nil end)
        :gsub("%^{('+)(}?)", function(q, rest) return '^{' .. ('\\prime'):rep(#q) .. (rest == '' and ' ' or rest) end):gsub("'+", function(q) return '{}^{' .. ('\\prime'):rep(#q) .. '}' end)
      if not from then break end
      out[#out + 1] = s:sub(from, to); at = to + 1
    end
    s = table.concat(out)
  end
  m.text = s
  return m
end

-- LaTeX writes headings and captions into the contents, too: these commands do not survive that.
local function moving(inlines)
  return inlines:walk{Math = function(m)
    for _, name in ipairs{'overset', 'underset', 'substack'} do m.text = m.text:gsub('\\' .. name, '\\protect%0') end
    return m
  end}
end

-- Pandoc turns the aligned lines of an equation into a plain matrix: \begin{matrix} a & {= b} \\ ... \end{matrix}
local function aligned(text)
  local body = text:match('^%s*\\begin{matrix}(.*)\\end{matrix}%s*$')
  if not body then return text end
  local out, cell, braces, envs, i, columns, widest = {}, {}, 0, 0, 1, 1, 1
  local function close(mark)
    local s = table.concat(cell):gsub('^%s+', ''):gsub('%s+$', '')
    local inner = s:match('^%b{}$')
    if inner then s = s:sub(2, -2) end
    if s == '' and not tex then s = '\\text{\194\160}' end  -- LibreOffice loses a row with an empty cell
    out[#out + 1] = s .. mark; cell = {}
    columns = mark == ' & ' and columns + 1 or 1
    widest = math.max(widest, columns)
  end
  while i <= #body do
    local env = body:match('^\\begin{', i) or body:match('^\\end{', i)
    local c = body:sub(i, i)
    if env then envs = envs + (env == '\\begin{' and 1 or -1) end
    if envs < 0 then return text end  -- two matrices side by side
    if c == '\\' then
      if body:sub(i, i + 1) == '\\\\' and braces == 0 and envs == 0 then close(' \\\\\n') else cell[#cell + 1] = body:sub(i, i + 1) end
      i = i + 2
    else
      if c == '{' then braces = braces + 1 elseif c == '}' then braces = braces - 1 end
      if c == '&' and braces == 0 and envs == 0 then close(' & ') else cell[#cell + 1] = c end
      i = i + 1
    end
  end
  close('')
  -- For Word a table: LibreOffice and others print the marks of Word's own aligned lines as "&". Pandoc writes those
  -- for the columns "rl", the "l" too many prevents it.
  local env = not tex and 'array' or widest == 1 and 'gathered' or 'aligned'
  local columns_of = tex and '' or '{' .. (widest == 1 and 'c' or ('rl'):rep(math.ceil(widest / 2)):sub(1, widest) .. 'l') .. '}'
  return '\\begin{' .. env .. '}' .. columns_of .. '\n' .. table.concat(out) .. '\n\\end{' .. env .. '}'
end

local function equation(d)
  local m, number, id
  d:walk{Math = function(x) m = m or x end, Span = function(s)
    if is(s, 'number') then number = flat(str(s)); if tex then record(s.content) end elseif s.identifier ~= '' then id = id or s.identifier end
  end}
  if not m then issue('formula'); return d.content end
  if id then index[id] = {kind = 'equation', id = id} else id = d.identifier end
  number = number or index[id] and index[id].number or ''
  local source = id
  id = safe(id)
  m.mathtype, m.text = 'DisplayMath', aligned(m.text)
  if tex then
    if number == '' then return rawblock('\\begin{equation*}\\phantomsection\\label{' .. id .. '}\n' .. m.text .. '\n\\end{equation*}') end
    numbered.equations = (numbered.equations or 0) + 1
    local plain, tag = bare(number), ''
    if number ~= '(' .. plain .. ')' then tag = '\\tag*{' .. latex{pandoc.Str(number)} .. '}'
    else
      if plain ~= tostring(numbered.equations) then tag = '\\tag{' .. latex{pandoc.Str(plain)} .. '}' end
      numbered[source] = plain
    end
    return rawblock('\\begin{equation}' .. tag .. '\\label{' .. id .. '}\n' .. m.text .. '\n\\end{equation}')
  end
  if number == '' then return pandoc.Div({pandoc.Para{m}}, {id = id}) end
  -- Word has no display formula with a number beside it. The usual way is a table without lines.
  local cells = {{pandoc.Plain{}}, {pandoc.Plain{m}}, {pandoc.Plain{pandoc.Span({pandoc.Str(number)}, {id = id})}}}
  return pandoc.utils.from_simple_table(pandoc.SimpleTable({}, {'AlignLeft', 'AlignCenter', 'AlignRight'}, {0.1, 0.8, 0.1}, {}, {cells}))
end

-- Headings ----------------------------------------------------------------------------------------

local LEVELS = {'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'}
local counts = {}
local function header(entry, content)
  local level = entry.level
  local h = pandoc.Header(level, content, {id = safe(entry.id)})
  if not tex then
    if entry.number == '' then h.classes = {'unnumbered'} end
    return {h}
  end
  if entry.number == '' or level > #LEVELS or entry.unlisted then  -- LaTeX lists all it numbers
    h.classes = {'unnumbered', entry.unlisted and 'unlisted' or nil}
    if entry.number ~= '' then h.content = pandoc.Inlines{pandoc.Str(entry.number), pandoc.Space()} .. h.content end
    return {h}
  end
  counts[level] = (counts[level] or 0) + 1
  for deeper = level + 1, #LEVELS do counts[deeper] = 0 end
  local own = {}
  for n = 1, level do own[n] = tostring(counts[n] or 0) end
  local number = bare(entry.number)
  numbered[entry.id] = number
  local out = pandoc.Blocks{}
  if number ~= table.concat(own, '.') or counts['own' .. level] then  -- "A", "II", "1.a": tell LaTeX, from here on for every heading of this level
    counts['own' .. level] = true
    out:insert(rawblock('\\renewcommand{\\the' .. LEVELS[level] .. '}{' .. latex{pandoc.Str(number)} .. '}'))
  end
  out:insert(h)
  return out
end

-- The content of a heading without the number Typst wrote before it.
-- Pandoc writes titles without a number into the contents as they are: formulas break the bookmarks of the PDF then.
local function plainly(m)  -- a formula as text, for the bookmarks. Pandoc's message about it would count as a lost formula.
  local text
  pandoc.log.silence(function() text = pandoc.write(pandoc.Pandoc{pandoc.Plain{m}}, 'plain') end)
  return pandoc.Str((text:gsub('%s+$', '')))
end
local function listed(h)
  h.content = moving(h.content):walk{Note = function(n) return pandoc.Note{pandoc.Plain(pandoc.utils.blocks_to_inlines(n.content, {pandoc.LineBreak()}))} end}
  if h.level > #LEVELS or h.classes:includes('unlisted') then return h end
  if not h.classes:includes('unnumbered') then
    local noted = false; h.content:walk{Note = function() noted = true end}
    -- Pandoc writes the title a second time then, without the note, and leaves formulas there as they are.
    if noted then h.content = signs(h.content):walk{traverse = 'topdown', Note = function(n) return n, false end, Math = function(m)
      return raw('\\texorpdfstring{' .. escaped{m} .. '}{' .. escaped{plainly(m)} .. '}')
    end} end
    return h
  end
  local function none() return {} end
  local title = h.content:walk{Note = none, Image = none, Span = function(s) return s.content end, Link = function(l) return l.content end}
  local plain = escaped{pandoc.Str(str(title:walk{RawInline = none, Math = plainly}))}
  local full = latex(title)
  h.classes:insert('unlisted')
  return {h, rawblock('\\addcontentsline{toc}{' .. LEVELS[h.level] .. '}{' .. (full == plain and full or '\\texorpdfstring{' .. full .. '}{' .. plain .. '}') .. '}')}
end

local function title_of(entry, list)
  local text = flat(str(list))
  if entry.number ~= '' and text:sub(1, #entry.number) == entry.number then
    list = list:clone(); keep_last(list, str(list), #flat(text:sub(#entry.number + 1)))
    if tex then record(entry.number) end
  end
  return list
end

local function numbered_title(entry, list)
  if tex or entry.number == '' then return list end
  return pandoc.Inlines{pandoc.Str(entry.number), pandoc.Space()} .. list
end

-- Templates replace headings with blocks of their own: [Chapter 1 \ Introduction], or the number in one block and the
-- title in the next. The index knows where they are. Returns the heading and how many blocks after this one it took.
local function restore(entry, block, after)
  local wanted, passed = flat(entry.text):lower(), pandoc.Inlines{}
  if wanted == '' then return end
  for n = 0, #after do
    local list = inlines_of(n == 0 and block or after[n])
    local full = str(list:walk{Span = function(s) if is(s, 'noteref') then return {} end end})
    local text = flat(full):lower()
    local before = #text - #wanted
    if before >= 0 and before <= 60 and text:sub(before + 1) == wanted then
      list = list:walk{Image = function() return {} end}  -- decoration
      local own = bare(text:sub(1, before)) == bare(entry.number):lower()  -- the number and nothing else
      record(passed); record(flat(full):sub(1, before))
      if tex or #passed > 0 or own then keep_last(list, full, #wanted) end
      if #passed > 0 or own then list = numbered_title(entry, list) end
      return header(entry, list:map(function(x) return x.t == 'LineBreak' and pandoc.Space() or x end)), n
    end
    if #text > 60 then return end
    if text ~= '' then passed:extend(list) end
  end
end

-- Figures and tables ------------------------------------------------------------------------------

local floats = {figure = 0, table = 0}
local words = {}  -- the word LaTeX prints before the number
local ALIGN = {l = 'AlignLeft', c = 'AlignCenter', r = 'AlignRight'}

local function width_of(cell)
  local longest, words_max = 0, 0
  for _, b in ipairs(cell.contents) do
    local s = str(b); longest = math.max(longest, #s)
    for w in s:gmatch('%S+') do words_max = math.max(words_max, #w) end
  end
  return math.min(longest, 60), words_max
end

local function tables(d)
  local t
  for _, b in ipairs(d.content) do if b.t == 'Table' then t = b end end
  if not t then return d.content end
  local letters, shares = attr(d, 'align'), {}
  for s in attr(d, 'widths'):gmatch('[%d%.]+') do shares[#shares + 1] = tonumber(s) end
  if tex and #shares ~= #t.colspecs then
    -- LaTeX does not break lines in a cell unless the column has a width.
    local sizes, total = {}, 0
    for n = 1, #t.colspecs do sizes[n] = 3 end
    local function measure(rows) for _, r in ipairs(rows) do
      if #r.cells == #sizes then for n, c in ipairs(r.cells) do local w, longest = width_of(c); sizes[n] = math.max(sizes[n], w, longest) end end
    end end
    measure(t.head.rows); for _, b in ipairs(t.bodies) do measure(b.body) end
    for _, n in ipairs(sizes) do total = total + n end
    shares = {}
    if total > 75 then for n, size in ipairs(sizes) do shares[n] = size / total end end
  end
  local specs = t.colspecs
  for n, spec in ipairs(specs) do
    spec[1] = ALIGN[letters:sub(n, n)] or spec[1]
    if #shares == #specs then spec[2] = shares[n] end
  end
  t.colspecs = specs
  return t
end

-- What cannot hold a float or a table of its own (a cell, a note, another figure) gets the content one by one.
local function unfloat(blocks)
  return pandoc.Blocks(blocks):walk{
    Figure = function(g) issue('nested'); return g.content .. g.caption.long end,
    Table = tex and function(t)
      issue('nested')
      local out = pandoc.Blocks{}
      local function rows(list) for _, r in ipairs(list) do
        local line = pandoc.Inlines{}
        for n, c in ipairs(r.cells) do
          if n > 1 then line:extend{pandoc.Str(','), pandoc.Space()} end
          line:extend(pandoc.utils.blocks_to_inlines(c.contents))
        end
        out:insert(pandoc.Para(line))
      end end
      rows(t.head.rows); for _, b in ipairs(t.bodies) do rows(b.body) end
      return out
    end or nil}
end

-- "Table 1: Metals" -> "Metals", also "TABLE I" and "Metals" on two lines
local function caption_text(entry, list)
  if entry.number == '' then return list end
  local text = str(list):gsub('\194\160', '  '):lower()
  local from, to = text:find(escape(bare(entry.number):lower()) .. '[%s%.:|%)]*', 1)
  if not from or from > #entry.text + 6 then return list end
  local rest = text:sub(to + 1)
  local dash = rest:match('^\226\128[\147\148]%s*') or ''
  record(str(list):sub(1, to))
  list = list:clone(); drop(list, to + #dash)
  return list
end

-- A caption has no place for a formula on a line of its own.
local function caption_blocks(blocks)
  return unfloat(blocks):walk{Div = function(d)
    if not is(d, 'equation') then return end
    local out = pandoc.Inlines{}
    d:walk{Math = function(m) m.mathtype = 'InlineMath'; out:insert(m) end}
    return pandoc.Plain(out)
  end}
end

local function empty(b)
  local found = false
  local function yes() found = true end
  pandoc.Blocks{b}:walk{Str = yes, Math = yes, Code = yes, Image = yes, RawInline = yes, CodeBlock = yes, RawBlock = yes, Table = yes, HorizontalRule = yes}
  return not found
end

local function figure(g)
  local entry = index[g.identifier] or {kind = 'other', number = '', text = ''}
  local id, body, caption = safe(g.identifier), pandoc.Blocks{}, g.caption.long
  for _, b in ipairs(g.content) do
    -- A template with its own caption leaves a plain block: it has the number.
    if #caption == 0 and entry.number ~= '' and b.t ~= 'Table' and #flat(str(b)) > 0 and flat(str(b)):lower():sub(1, #entry.text) == entry.text:lower() then caption = pandoc.Blocks{b}
    elseif not empty(b) then body:insert(b) end
  end
  local list = pandoc.utils.blocks_to_inlines(caption)
  if #list == 0 then
    return pandoc.Div(body, {id = id})
  end
  local single = #body == 1 and body[1].t == 'Table' and body[1]
  if not single then
    for _, b in ipairs(body) do if b.t == 'Table' then entry.split = true end end
  end
  if not tex or entry.number == '' or entry.split then
    caption = pandoc.Blocks{pandoc.Plain(list)}
    if tex and not single then  -- \caption would add a number
      return pandoc.Div(body .. {pandoc.Para(list)}, {id = id})
    end
    if tex then return pandoc.Blocks{pandoc.Div({pandoc.Para(list)}, {id = id}), single} end
    if single then single.caption = pandoc.Caption(caption); return pandoc.Div({single}, {id = id}) end
    if entry.split then
      return pandoc.Div(body .. {styled('Image Caption', list)}, {id = id})
    end
    return pandoc.Figure(body, pandoc.Caption(caption), {id = id})
  end
  if entry.text == '' then entry.text = flat(str(list)):match('^(%a[%w\128-\255]*) ' .. escape(bare(entry.number)) .. '[%s%.:]') or '' end
  local kind = single and 'table' or 'figure'
  floats[kind] = floats[kind] + 1
  local number, change = bare(entry.number), {}
  if number ~= tostring(floats[kind]) then change[#change + 1] = '\\renewcommand{\\the' .. kind .. '}{' .. latex{pandoc.Str(number)} .. '}' end
  words[kind] = words[kind] or entry.text
  if words[kind] ~= entry.text then change[#change + 1] = '\\renewcommand{\\' .. kind .. 'name}{' .. latex(pandoc.Inlines(entry.text)) .. '}' end
  numbered[g.identifier] = number
  list = moving(caption_text(entry, list)):walk{Math = function(m)  -- longtable makes a space of \\ and fails at \begin outside of braces
    if m.text:match('\\begin') then m.text = m.text:gsub('\\\\%s', '\\cr '); return {raw('{'), m, raw('}')} end
  end}
  caption = pandoc.Caption{pandoc.Plain(list)}
  local out
  if single then single.caption = caption; single.identifier = id; out = single
  else out = pandoc.Figure(unfloat(body), caption, {id = id}) end
  if #change == 0 then return out end
  return pandoc.Blocks{rawblock('\\begingroup' .. table.concat(change)), out, rawblock('\\endgroup')}
end

-- Notes, citations, references --------------------------------------------------------------------

local notes, bibliography = {}, nil
local function read_notes(d)
  for _, list in ipairs(d.content) do for _, item in ipairs(list.content or {}) do
    local id
    item = pandoc.Blocks(item):walk{Span = function(s) if is(s, 'item') then id = id or s.identifier; return {} end end}
    if id then notes[id] = item end
  end end
end

local function cite(s, inside)
  if not is(s, 'cite') then return end
  local form, key = attr(s, 'form'), attr(s, 'key')
  local supplement
  local content = s.content:filter(function(x) if is(x, 'supplement') then supplement = x.content; return false end return true end)
  if not input.keys[key] then record(supplement or ''); return content end
  local command = ({prose = 'textcite', author = 'citeauthor', year = 'citeyear', full = 'fullcite', none = 'nocite'})[form] or 'autocite'
  record(s.content)
  s:walk{Span = function(x) if is(x, 'noteref') and notes[attr(x, 'note')] then record(notes[attr(x, 'note')]) end end}  -- styles with notes
  if form == 'none' or supplement and str(supplement) == '' then supplement = nil end
  local source = (supplement and '[{' .. latex(supplement) .. '}]' or '') .. '{' .. key .. '}'
  if input.notes and (command == 'autocite' or command == 'textcite') then  -- biblatex's own notes get lost in captions
    local out = pandoc.Inlines{raw('\\cite' .. source)}
    if not inside then out = pandoc.Inlines{pandoc.Note{pandoc.Plain{out[1], pandoc.Str('.')}}} end
    if command == 'textcite' then out:insert(1, raw('\\citeauthor{' .. key .. '}')) end
    return out
  end
  return raw('\\' .. command .. source)
end

local function join_cites(list)  -- \autocite{a} \autocite{b} -> \autocite{a,b}
  local out = pandoc.Inlines{}
  for _, x in ipairs(list) do
    if x.t == 'Note' and out[#out] and out[#out].t == 'Space' and str(x.content) == '.' then out:remove() end  -- a citation as a note stands at its word
    local key = x.t == 'RawInline' and x.text:match('^\\autocite{(.*)}$')
    local n = #out
    local before = key and (out[n] and out[n].t == 'Space' and n - 1 or n)
    local other = before and out[before] and out[before].t == 'RawInline' and out[before].text:match('^\\autocite{(.*)}$')
    if other then
      out[before] = raw('\\autocite{' .. other .. ',' .. key .. '}')
      if before < n then out:remove(n) end
    else out:insert(x) end
  end
  return out
end

-- Code as lines of text, where LaTeX allows no verbatim: in a note, in a cell and around its own end.
local function code_lines(b)
  local lines = pandoc.List{}
  for line in (b.text .. '\n'):gmatch('(.-)\n') do lines:insert(pandoc.Inlines(line == '' and {} or {pandoc.Code(line)})) end
  return pandoc.LineBlock(lines)
end
local function confined(blocks)
  blocks = unfloat(blocks)
  return tex and blocks:walk{CodeBlock = code_lines} or blocks
end

local function lead(blocks, inlines) -- put them before the text of the blocks
  local first = blocks[1]
  if first and (first.t == 'Para' or first.t == 'Plain') then first.content = pandoc.Inlines(inlines) .. first.content; blocks[1] = first
  else blocks:insert(1, pandoc.Plain(inlines)) end
  return blocks
end

local visit, inline
local used_notes, inner, stars, nested = {}, nil, '', 0
local function note(s)
  local id = attr(s, 'note')
  if not notes[id] or used_notes[id] then
    local number = tonumber(str(s.content))
    if number and (used_notes[id] or 0) > 0 then record(s.content); return pandoc.Superscript{pandoc.Str(tostring(number - used_notes[id]))} end
    return pandoc.Superscript(s.content)
  end
  local outer = inner
  if outer then nested = nested + 1 end
  used_notes[id] = nested  -- they have a number in Typst only
  inner, stars = pandoc.Blocks{}, outer and stars or ''
  local body = confined(visit(notes[id]):walk(inline)) .. inner
  inner = outer
  if not outer then return pandoc.Note(body) end
  -- Word has no note inside a note, and LaTeX often loses it: its text follows in the outer one.
  stars = stars .. '*'  -- Typst's number would look like one of the notes that Word counts
  local sign = pandoc.Superscript{pandoc.Str(stars)}
  outer:extend(lead(body, {sign, pandoc.Space()}))
  return sign
end

-- In a merged cell LaTeX takes the "&" of an address for the next cell.
local function cell_link(l)
  if not l.target:match('^%a[%w%-%._~:/?#@!&\'()*+,;=%%]*$') or not l.target:match('&') then return end
  return pandoc.Inlines{raw('\\href{' .. l.target:gsub('[&#%%_]', '\\%0') .. '}{')} .. l.content .. {raw('}')}
end

local targets = {}
local function link(l)
  local id = l.target:match('^#(.+)$')
  if not id then
    -- Web and mail addresses only: a click in Word could start other programs.
    local scheme = l.target:match('^%a+:'); scheme = scheme and scheme:lower()
    if scheme == 'mailto:' or scheme == 'tel:' or (scheme == 'https:' or scheme == 'http:') and l.target:match('^%a+://') then return pandoc.Link(l.content, l.target) end
    return l.content
  end
  if not targets[safe(id)] then return l.content end
  local number = tex and numbered[id]
  if number then
    local text = flat(str(l.content))
    local parens = index[id].kind == 'equation' and text:sub(-#number - 2) == '(' .. number .. ')'
    if parens or text:sub(-#number) == number then
      local before = text:sub(1, #text - #number - (parens and 2 or 0))
      if not before:match('[%w%.]$') then
        local out = pandoc.Inlines{}
        record(text:sub(#before + 1))
        before = before:gsub(' $', '\194\160')
        if before ~= '' then out:insert(pandoc.Str(before)) end
        out:insert(raw((parens and '\\eqref{' or '\\ref{') .. safe(id) .. '}'))
        return out
      end
    end
  end
  return pandoc.Link(l.content, '#' .. safe(id))
end

-- Contents ----------------------------------------------------------------------------------------

local function openxml(s) return pandoc.RawInline('openxml', s) end
local function contents(d)
  local kind, title, entries = nil, pandoc.Blocks{}, pandoc.Blocks{}
  record(d.content)
  d.content = d.content:walk{Span = function(s)  -- the note stays at the heading
    if not is(s, 'noteref') then return end
    if notes[attr(s, 'note')] then record(notes[attr(s, 'note')]) end
    return {}
  end}
  local function entry(list, level)
    for _, item in ipairs(list.content) do
      for _, b in ipairs(item) do
        if b.t == 'BulletList' or b.t == 'OrderedList' then entry(b, level + 1)
        else
          local target
          b:walk{Link = function(l) target = target or index[l.target:sub(2)] end}
          kind = kind or target
          local text = inlines_of(b)
          local formulas = false; b:walk{Math = function() formulas = true end}
          if target and target.kind == 'heading' and target.text ~= '' and not formulas then  -- without the page of the HTML, which has none
            level, text = target.level, pandoc.Inlines{pandoc.Link((target.number ~= '' and target.number .. ' ' or '') .. target.text, '#' .. target.id)}
          end
          entries:insert(styled('TOC ' .. math.min(level, 9), text))
        end
      end
    end
  end
  for _, b in ipairs(d.content) do
    if b.t == 'BulletList' or b.t == 'OrderedList' then entry(b, 1) else title:insert(b) end
  end
  if #entries == 0 then return title end
  if tex then
    for _, b in ipairs(title) do if b.t == 'Header' then b.classes = {'unnumbered', 'unlisted'} end end
    -- The commands print titles of their own.
    local command = kind and ({heading = 'tableofcontents', figure = 'listoffigures', table = 'listoftables'})[kind.kind]
    if command then return title .. {rawblock('\\makeatletter\\@starttoc{' .. ({tableofcontents = 'toc', listoffigures = 'lof', listoftables = 'lot'})[command] .. '}\\makeatother')} end
    return title .. entries
  end
  if not kind or kind.kind ~= 'heading' then return title .. entries end
  -- Around the entries a field: Word fills in the page numbers when the reader updates it.
  local first, last = entries[1].content[1], entries[#entries].content[1]
  first.content = pandoc.Inlines{openxml('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>')} .. first.content
  entries[1].content = {first}
  last = entries[#entries].content[1]
  last.content = last.content .. {openxml('<w:r><w:fldChar w:fldCharType="end"/></w:r>')}
  entries[#entries].content = {last}
  return title .. entries
end

local function references(d)  -- the list at the end, as Typst formatted it
  local out = pandoc.Blocks{}
  for _, b in ipairs(d.content) do
    if b.t ~= 'BulletList' and b.t ~= 'OrderedList' then out:insert(b)
    elseif input.bibliography then record(b); out:insert(rawblock('\\printbibliography[heading=none]'))
    else for _, item in ipairs(b.content) do
      local id
      item = pandoc.Blocks(item):walk{Span = function(s)
        if is(s, 'item') then id = id or s.identifier; return {} end
        if s.classes:includes('prefix') then return s.content .. {pandoc.Space()} end
      end}
      local div = styled('Bibliography', pandoc.utils.blocks_to_inlines(item)); div.identifier = safe(id or '')
      out:insert(div)
    end end
  end
  return out
end

-- The document ------------------------------------------------------------------------------------

local title_seen = false
-- The block with the title of the document, and the authors if they come next: the same line break or the next block.
local function document_title(b, after)
  if title_seen or not input.title or input.title == '' then return end
  local list, wanted = inlines_of(b), flat(input.title):lower()
  if flat(str(list)):sub(1, #wanted):lower() ~= wanted then return end
  local rest
  for n, x in ipairs(list) do
    if x.t == 'LineBreak' and #flat(str(pandoc.Inlines{table.unpack(list, 1, n - 1)})) >= #wanted then
      rest = pandoc.Inlines{table.unpack(list, n + 1)}; list = pandoc.Inlines{table.unpack(list, 1, n - 1)}; break
    end
  end
  if #flat(str(list)) > #wanted + 2 then return end
  title_seen = true
  local skipped = 0
  local authors = rest or after and inlines_of(after)
  if authors and input.authors ~= '' and flat(str(authors)) == flat(input.authors) then
    if not rest then skipped = 1 end
    rest = nil
  else authors = nil end
  local out
  if tex then
    -- no marker and no picture: their packages are only there for the text
    list = list:walk{Image = function() return {} end, Span = function(s) if s.classes:includes('mark') then return s.content end end}
    out = pandoc.Blocks{rawblock('\\title{' .. latex(list) .. '}\\author{' .. (authors and latex(authors) or '') .. '}\\date{}\\maketitle')}
  else
    out = pandoc.Blocks{styled('Title', list)}
    if authors then out:insert(styled('Author', authors)) end
  end
  if rest then out:insert(pandoc.Para(rest)) end
  return out, skipped
end

-- "a)" as Word and LaTeX count it, other numbers as text: "3., 4., 7.", "Step 1"
local STYLES = {['1'] = 'Decimal', a = 'LowerAlpha', A = 'UpperAlpha', i = 'LowerRoman', I = 'UpperRoman'}
local function enumeration(d)
  local list, labels
  for _, b in ipairs(d.content) do
    if b.t == 'OrderedList' then list = b elseif is(b, 'numbers') then labels = b.content end
  end
  if not list then return visit(d.content) end
  local items = list.content:map(function(item) return visit(item) end)
  local open, sign, close = attr(d, 'style'):match('^(%(?)(%w)([%.%)])$')
  if sign then
    return pandoc.OrderedList(items, pandoc.ListAttributes(tonumber(attr(d, 'start')) or 1, STYLES[sign], open ~= '' and 'TwoParens' or close == ')' and 'OneParen' or 'Period'))
  end
  local out = pandoc.Blocks{}
  for n, item in ipairs(items) do
    local label = labels and labels[n] and labels[n].content or pandoc.Inlines{}
    if tex and #str(label) < 15 and not str(label):match('^%s*$') and not label:find_if(function(x) return x.t ~= 'Str' and x.t ~= 'Space' end) then
      items[n] = lead(item, {raw('[{' .. latex(label) .. '}]')})
    elseif tex then items[n] = lead(item, pandoc.Inlines{raw('[]')} .. label .. {pandoc.Space()})  -- would stand outside of the page
    else out:extend(lead(item, label .. {pandoc.Space()})) end
  end
  return tex and pandoc.BulletList(items) or out
end

function visit(blocks)
  local out, k = pandoc.Blocks{}, 1
  local function add(x) if x.t then out:insert(x) else out:extend(x) end end
  local function add_title(b)
    local made, skipped = document_title(b, blocks[k + 1])
    if made then add(made); k = k + skipped end
    return made
  end
  while k <= #blocks do
    local b = blocks[k]
    local entry = b.identifier and b.identifier ~= '' and index[b.identifier]
    local run_in  -- a heading at the start of a paragraph
    if (b.t == 'Para' or b.t == 'Plain') and b.content[1] and b.content[1].t == 'Span' then
      local e = index[b.content[1].identifier]
      if e and e.kind == 'heading' then run_in = e end
    end
    if b.t == 'Header' then
      if entry and entry.kind == 'heading' then add(header(entry, numbered_title(entry, title_of(entry, b.content))))
      elseif not add_title(b) then add(pandoc.Header(math.max(b.level - 1, 1), b.content, {class = 'unnumbered'})) end
    elseif run_in then
      local list = b.content:clone()
      local first = list:remove(1)
      if str(first) == '' then first, list = pandoc.Span(list), pandoc.Inlines{} end
      local made, skipped = restore(run_in, first, {table.unpack(blocks, k + 1, k + 2)})
      if made then
        add(made); k = k + skipped
        if list[1] and list[1].t == 'Str' and list[1].text:match('^[%.:]$') then list:remove(1) end
        while list[1] and list[1].t == 'Space' do list:remove(1) end
        if #list > 0 and skipped == 0 then add(pandoc.Para(list)) end
      else issue('heading'); add(b) end
    elseif entry and entry.kind == 'heading' then
      local made, skipped = restore(entry, b, {table.unpack(blocks, k + 1, k + 2)})
      if made then add(made); k = k + skipped else issue('heading'); add(visit(b.content)) end
    elseif is(b, 'equation') then add(equation(b))
    elseif is(b, 'table') then add(tables(b))
    elseif is(b, 'enum') then add(enumeration(b))
    elseif is(b, 'toc') then b.content = visit(b.content); add(contents(b))
    elseif attr(b.attributes and b or pandoc.Div{}, 'role') == 'doc-bibliography' then
      b.content = visit(b.content); add(references(b))
    elseif b.t == 'Figure' then
      b.content = visit(b.content); b.caption.long = visit(caption_blocks(b.caption.long)); add(figure(b))
    elseif b.t == 'Div' then
      if #b.content > 1 or not add_title(b) then
        b.content = visit(b.content)
        if b.identifier ~= '' then add(pandoc.Div(b.content, {id = safe(b.identifier)})) else add(b.content) end
      end
    elseif b.t == 'BlockQuote' then b.content = visit(b.content); add(b)
    elseif b.t == 'BulletList' or b.t == 'OrderedList' then
      b.content = b.content:map(function(item) return visit(item) end); add(b)
    elseif b.t == 'DefinitionList' then
      -- in braces: LaTeX's term ends at the first bracket
      b.content = b.content:map(function(item) return {tex and pandoc.Inlines{raw('{')} .. item[1] .. {raw('}')} or item[1], pandoc.List(item[2]):map(function(x) return visit(x) end)} end); add(b)
    elseif b.t ~= 'Para' and b.t ~= 'Plain' or not add_title(b) then add(b) end
    k = k + 1
  end
  return out
end

local function image(i)
  if not input.images[i.src] then issue('image'); return pandoc.Emph{pandoc.Str(input.missing)} end
  if not tex then
    local file = assert(io.open(i.src, 'rb'))
    pandoc.mediabag.insert(i.src, i.src:match('%.png$') and 'image/png' or 'image/jpeg', file:read('a')); file:close()
  end
  local size = {}
  for _, name in ipairs{'width', 'height'} do if attr(i, name):match('^[%d%.]+[%%pt]+$') then size[name] = attr(i, name) end end
  return pandoc.Image(i.caption, i.src, '', size)
end

local function span(s)
  if is(s, 'noteref') then return note(s) end
  if is(s, 'page') then issue('page'); return s.content end
  local style = attr(s, 'style')
  if style:match('underline') then return pandoc.Underline(s.content) end
  if s.identifier ~= '' then return pandoc.Span(s.content, {id = safe(s.identifier)}) end
  if s.classes:includes('mark') then return tex and s.content or pandoc.Span(s.content, {class = 'mark'}) end
  return s.content
end

function Pandoc(d)
  -- Only what the filter itself writes may be raw.
  local blocks = read_index(d.blocks):walk{RawBlock = function() return {} end, RawInline = function() return {} end, Math = formula, Superscript = function(x)
    local ref = x.content[1]
    if not ref or not is(ref, 'noteref') then return end
    ref.content = x.content[2].content:walk{Image = function() return {} end}  -- the link with the number
    return ref
  end}
  blocks = blocks:filter(function(b) if is(b, 'notes') then read_notes(b); return false end return true end)
  -- First of all: citations can stand in notes and can be notes.
  blocks = blocks:walk{Span = function(s) return cite(s) end}
  for id, item in pairs(notes) do notes[id] = item:walk{Span = function(s) return cite(s, true) end} end
  blocks = visit(blocks)
  inline = {Image = image, Span = span}
  local cells = {Table = function(t)
    local function rows(list) for _, r in ipairs(list) do
      local cs = r.cells
      for _, c in ipairs(cs) do c.contents = confined(visit(c.contents)) end
      r.cells = cs
    end return list end
    local head, bodies = t.head, t.bodies
    head.rows = rows(head.rows); t.head = head
    for _, b in ipairs(bodies) do b.body = rows(b.body) end
    t.bodies = bodies
    return t, false
  end, traverse = 'topdown'}
  blocks = blocks:walk(cells)
  blocks = blocks:walk(inline)
  local function known(x) if x.identifier ~= '' then targets[x.identifier] = true end end
  blocks:walk{Div = known, Span = known, Header = known, Table = known, Figure = known, RawBlock = function(b)
    for id in b.text:gmatch('\\label{([^}]*)}') do targets[id] = true end
  end}
  blocks = blocks:walk{Link = link}
  if tex then
    blocks = blocks:walk{Table = function(t) return t:walk{Link = cell_link} end}
    blocks = signs(lines(blocks:walk{Header = listed}):walk{Inlines = join_cites, CodeBlock = function(b) if b.text:match('\\end%s*{%s*verbatim') then return code_lines(b) end end})
    local start = pandoc.Blocks{}
    for _, kind in ipairs{'figure', 'table'} do
      if words[kind] then start:insert(rawblock('\\renewcommand{\\' .. kind .. 'name}{' .. latex(pandoc.Inlines(words[kind])) .. '}')) end
    end
    -- \maketitle begins a page: with a logo before it the first page would be almost empty.
    blocks = blocks:walk{RawBlock = function(b) if b.text:match('^\\title{') then start:insert(1, b); return {} end end}
    blocks = start .. blocks
  end
  for name, value in pairs{issues = issues, printed = printed} do
    local o = assert(io.open(name .. '.json', 'wb')); o:write(pandoc.json.encode(value)); o:close()
  end
  return pandoc.Pandoc(blocks, {lang = d.meta.lang})
end
