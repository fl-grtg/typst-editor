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
local function latex(inlines) return (pandoc.write(pandoc.Pandoc{pandoc.Plain(inlines)}, 'latex'):gsub('%s+$', '')) end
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
      if not index[id] or index[id].number == '' then index[id] = {kind = attr(b, 'kind'), id = id, level = tonumber(attr(b, 'level')) or 1, text = attr(b, 'text'), number = number} end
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
    if is(s, 'number') then number = flat(str(s)) elseif s.identifier ~= '' then id = id or s.identifier end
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
  if entry.number == '' or level > #LEVELS then
    h.classes = {'unnumbered'}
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
local function title_of(entry, list)
  local text = flat(str(list))
  if entry.number ~= '' and text:sub(1, #entry.number) == entry.number then
    list = list:clone(); drop(list, #entry.number)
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
  local wanted, passed = flat(entry.text):lower(), false
  if wanted == '' then return end
  for n = 0, #after do
    local list = inlines_of(n == 0 and block or after[n])
    local text = flat(str(list)):lower()
    local before = #text - #wanted
    if before >= 0 and before <= 60 and text:sub(before + 1) == wanted then
      list = list:walk{Image = function() return {} end}  -- decoration
      local own = bare(text:sub(1, before)) == bare(entry.number):lower()  -- the number and nothing else
      if tex or passed or own then drop(list, #str(list) - #wanted) end
      if passed or own then list = numbered_title(entry, list) end
      return header(entry, list:map(function(x) return x.t == 'LineBreak' and pandoc.Space() or x end)), n
    end
    if #text > 60 then return end
    passed = passed or text ~= ''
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
  list = list:clone(); drop(list, to + #dash)
  return list
end

local function has_picture(b)
  local found = false
  pandoc.Blocks{b}:walk{Image = function() found = true end, Math = function() found = true end}
  return found
end

local function figure(g)
  local entry = index[g.identifier] or {kind = 'other', number = '', text = ''}
  local id, body, caption = safe(g.identifier), pandoc.Blocks{}, g.caption.long
  for _, b in ipairs(g.content) do
    -- A template with its own caption leaves a plain block: it has the number.
    if #caption == 0 and entry.number ~= '' and b.t ~= 'Table' and #flat(str(b)) > 0 and flat(str(b)):lower():sub(1, #entry.text) == entry.text:lower() then caption = pandoc.Blocks{b}
    elseif b.t == 'Table' or b.t == 'Figure' or str(b) ~= '' or has_picture(b) then body:insert(b) end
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
  caption = pandoc.Caption{pandoc.Plain(caption_text(entry, list))}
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

local function cite(s)
  local form, key = attr(s, 'form'), attr(s, 'key')
  local supplement
  local content = s.content:filter(function(x) if is(x, 'supplement') then supplement = x.content; return false end return true end)
  if not input.keys[key] then return content end
  local command = ({prose = 'textcite', author = 'citeauthor', year = 'citeyear', full = 'fullcite', none = 'nocite'})[form] or 'autocite'
  if form == 'none' or supplement and str(supplement) == '' then supplement = nil end
  return raw('\\' .. command .. (supplement and '[{' .. latex(supplement) .. '}]' or '') .. '{' .. key .. '}')
end

local function join_cites(list)  -- \autocite{a} \autocite{b} -> \autocite{a,b}
  local out = pandoc.Inlines{}
  for _, x in ipairs(list) do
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

local used_notes = {}
local function note(s)
  local id = attr(s, 'note')
  if not notes[id] or used_notes[id] then return pandoc.Superscript(s.content) end
  used_notes[id] = true
  return pandoc.Note(unfloat(notes[id]))
end

local targets = {}
local function link(l)
  local id = l.target:match('^#(.+)$')
  if not id then
    -- Web and mail addresses only: a click in Word could start other programs.
    if l.target:match('^https?://') or l.target:match('^mailto:') or l.target:match('^tel:') then return pandoc.Link(l.content, l.target) end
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
  local function entry(list, level)
    for _, item in ipairs(list.content) do
      for _, b in ipairs(item) do
        if b.t == 'BulletList' or b.t == 'OrderedList' then entry(b, level + 1)
        else
          local target
          b:walk{Link = function(l) target = target or index[l.target:sub(2)] end}
          kind = kind or target
          local text = inlines_of(b)
          if target and target.kind == 'heading' and target.text ~= '' then  -- without the page of the HTML, which has none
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
    elseif input.bibliography then out:insert(rawblock('\\printbibliography[heading=none]'))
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
  if tex then out = pandoc.Blocks{rawblock('\\title{' .. latex(list) .. '}\\author{' .. (authors and latex(authors) or '') .. '}\\date{}\\maketitle')}
  else
    out = pandoc.Blocks{styled('Title', list)}
    if authors then out:insert(styled('Author', authors)) end
  end
  if rest then out:insert(pandoc.Para(rest)) end
  return out, skipped
end

local function visit(blocks)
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
    elseif is(b, 'toc') then b.content = visit(b.content); add(contents(b))
    elseif attr(b.attributes and b or pandoc.Div{}, 'role') == 'doc-bibliography' then
      b.content = visit(b.content); add(references(b))
    elseif b.t == 'Figure' then
      b.content = visit(b.content); b.caption.long = visit(b.caption.long); add(figure(b))
    elseif b.t == 'Div' then
      if #b.content > 1 or not add_title(b) then
        b.content = visit(b.content)
        if b.identifier ~= '' then add(pandoc.Div(b.content, {id = safe(b.identifier)})) else add(b.content) end
      end
    elseif b.t == 'BlockQuote' then b.content = visit(b.content); add(b)
    elseif b.t == 'BulletList' or b.t == 'OrderedList' then
      b.content = b.content:map(function(item) return visit(item) end); add(b)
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
  if is(s, 'supplement') then return end  -- for cite()
  if is(s, 'noteref') then return note(s) end
  if is(s, 'cite') then return cite(s) end
  local style = attr(s, 'style')
  if style:match('underline') then return pandoc.Underline(s.content) end
  if s.identifier ~= '' then return pandoc.Span(s.content, {id = safe(s.identifier)}) end
  if s.classes:includes('mark') then return tex and s.content or pandoc.Span(s.content, {class = 'mark'}) end
  return s.content
end

function Pandoc(d)
  -- Only what the filter itself writes may be raw.
  local blocks = read_index(d.blocks):walk{RawBlock = function() return {} end, RawInline = function() return {} end, Math = function(m)
    m.text = m.text:gsub('[_^]{}', ''); return m  -- Word shows empty boxes for them
  end}
  blocks = blocks:filter(function(b) if is(b, 'notes') then read_notes(b); return false end return true end)
  blocks = visit(blocks)
  local inline = {Image = image, Span = span}
  for id, item in pairs(notes) do notes[id] = visit(item):walk(inline) end
  local cells = {Table = function(t)
    local function rows(list) for _, r in ipairs(list) do
      local cs = r.cells
      for _, c in ipairs(cs) do c.contents = unfloat(visit(c.contents)) end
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
    blocks = blocks:walk{Inlines = join_cites}
    local start = pandoc.Blocks{}
    for _, kind in ipairs{'figure', 'table'} do
      if words[kind] then start:insert(rawblock('\\renewcommand{\\' .. kind .. 'name}{' .. latex(pandoc.Inlines(words[kind])) .. '}')) end
    end
    -- \maketitle begins a page: with a logo before it the first page would be almost empty.
    blocks = blocks:walk{RawBlock = function(b) if b.text:match('^\\title{') then start:insert(1, b); return {} end end}
    blocks = start .. blocks
  end
  local o = assert(io.open('issues.json', 'wb')); o:write(pandoc.json.encode(issues)); o:close()
  return pandoc.Pandoc(blocks, {lang = d.meta.lang})
end
