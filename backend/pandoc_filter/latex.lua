-- LaTeX: puts the items of backend/latex/rewrite.py back in place and writes floats, theorems and marks.
-- The text holds keys such as x1f..i12; what they stand for is in input.items. The key is random for each import.
local C = ...
local input, issue, quoted, inline, raw, rawblock = C.input, C.issue, C.quoted, C.inline, C.raw, C.rawblock
local str = pandoc.utils.stringify
local L = {used = {}, headings = false, equations = false, marks = 0}
if input.kind ~= 'latex' then return L end

local pattern = '^' .. input.key .. '(%d+)$'
for _, i in ipairs(input.items) do  -- JSON has no whole numbers
  i.within = i.within and math.tointeger(i.within); i.level = i.level and math.tointeger(i.level); i.skip = i.skip and math.tointeger(i.skip) or 0
end
local whole = {}  -- labels of formulas whose number has its brackets already: Typst takes them off only from a plain pattern
for _, i in ipairs(input.items) do
  if i.type == 'math' and i.label ~= '' and (i.tag or i.letter or math.tointeger(input.within) > 0) then whole[i.label] = true end
end
function L.lettered(letter)  -- 1a, 1b, ... in subequations
  local within = math.tointeger(input.within)
  return within > 0 and 'within(' .. within .. ', "(1' .. letter .. ')")' or 'n => "(" + str(n) + "' .. letter .. ')"'
end
local function item(text)
  local n = text and text:match(pattern)
  return n and input.items[tonumber(n)]
end
local BLOCKS = {outline = true, bibliography = true, appendix = true, code = true}

-- Marks -------------------------------------------------------------------------------------------

local ISSUES = {drawing = 'drawing', picture = 'image_missing', format = 'image_format', file = 'missing_file', formula = 'formula', source = 'citation', reference = 'reference', table = 'table'}
local function mark(kind, text, code)
  L.marks = L.marks + 1
  issue(ISSUES[kind])
  local name = text ~= '' and ': ' .. (code and '#raw(' .. quoted(text) .. ')' or inline{pandoc.Str(text)}) or ''
  return '#todo[' .. inline{pandoc.Str(input.marks[kind == 'format' and 'picture' or kind])} .. name .. ']'
end
function L.formula(tex, display)
  local text = mark('formula', tex, true)
  return display and '#box(width: 85%)' .. '[' .. text .. ']' or text
end

-- Items to Pandoc's own elements, before all other steps ------------------------------------------

local function equation(i)
  local id = i.label ~= '' and i.label or nil
  if i.numbered then L.equations = true end
  if i.rows then issue('equation_rows') end
  return pandoc.Span({}, pandoc.Attr(id or '', {'x-equation'}, {['x-number'] = i.tag and '(' .. i.tag .. ')' or '', ['x-numbered'] = i.numbered and 'yes' or '', ['x-letter'] = i.letter or '', ['x-skip'] = tostring(i.skip), ['x-tex'] = i.tex}))
end

local function references(i)
  local out = pandoc.Inlines{}
  for k, label in ipairs(i.labels) do
    if k > 1 then out:insert(pandoc.Str(',')); out:insert(pandoc.Space()) end
    label = input.alias[label] or label
    if input.numbers[label] then out:insert(pandoc.Str(input.numbers[label]))
    else out:insert(pandoc.Link({}, '#' .. label, '', {['x-form'] = i.form})) end
  end
  return out
end

local function inline_item(c)
  local i = item(c.text)
  if not i then return end
  if i.type == 'math' then return i.display and equation(i) or pandoc.Math('InlineMath', i.tex) end
  if i.type == 'image' then return pandoc.Image({}, i.path, '', i.width ~= '' and {width = i.width} or {}) end
  if i.type == 'ref' then return references(i) end
  if i.type == 'mark' then return raw(mark(i.kind, i.text)) end
  if i.type == 'code' then return pandoc.Code(i.text, {class = i.language}) end
  return {}
end

local function block_item(list)
  local out, changed = pandoc.Blocks{}, false
  for _, b in ipairs(list) do
    local i = (b.t == 'Para' or b.t == 'Plain') and #b.content == 1 and b.content[1].t == 'Code' and item(b.content[1].text)
    if i and BLOCKS[i.type] then
      changed = true
      if i.type == 'code' then out:insert(pandoc.CodeBlock(i.text, {class = i.language}))
      elseif i.type == 'bibliography' then
        if not L.place then L.place, L.bare = '/*' .. input.key .. '*/', i.bare; out:insert(pandoc.RawBlock('typst', L.place)) end
      elseif i.type == 'outline' then out:insert(rawblock(i.of == '' and '#outline()'
        or '#outline(title: [' .. input.words[i.of == 'image' and 'figures' or 'tables'] .. '], target: figure.where(kind: ' .. i.of .. '))'))
      else out:insert(rawblock '#counter(heading).update(0)\n#set heading(numbering: "A.1")') end
    else out:insert(b) end
  end
  if changed then return out end
end

local function header(h)
  local i
  h.content = h.content:walk{Code = function(c)
    local found = item(c.text)
    if found and found.type == 'section' then i = found; return {} end
  end}
  if not i then return h end
  h.level = math.max(1, i.level - (input.chapters and 1 or 2) + 1)
  h.identifier, h.classes = i.label, i.numbered and {} or {'unnumbered'}
  L.headings = L.headings or i.numbered
  return h
end

local function cite(c)
  local out, known = pandoc.Inlines{}, pandoc.List{}
  for _, x in ipairs(c.citations) do
    local name = input.cites[x.id] or x.id
    if input.keys[name] then
      x.id = name
      if #x.prefix > 0 then out:extend(x.prefix); out:insert(pandoc.Space()); x.prefix = {} end
      known:insert(x)
    else
      if #out > 0 then out:insert(pandoc.Space()) end
      out:insert(raw(mark('source', name)))
    end
  end
  if #known > 0 then c.citations = known; c.content = {}; out:insert(c) end
  return out
end

-- A reference in a formula stands there as text with our key.
function L.fill(body)
  if not body:find(input.key, 1, true) then return body end
  body = body:gsub('upright%("' .. input.key .. 'm"%)%s*mat%(delim: "%("', 'mat(delim: #none'):gsub('upright%("' .. input.key .. 'm"%)%s*vec%(', 'vec(delim: #none, ')
  body = body:gsub('upright%(("' .. input.key .. '%d+")%)', '%1')
  body = body:gsub('\\?%(%s*("' .. input.key .. '(%d+)")%s*\\?%)', function(all, n)
    local i = input.items[tonumber(n)]
    if i and i.labels and whole[input.alias[i.labels[1]] or i.labels[1]] then return all end
  end)
  body = body:gsub('"' .. input.key .. '(%d+)"', function(n)
    local i = input.items[tonumber(n)]
    if not i or not i.labels then return quoted(i and i.text or '?') end
    local label = input.alias[i.labels[1]] or i.labels[1]
    local found = C.by_id[label]
    if not found or C.labels[found] == 'plain' then return input.numbers[label] and quoted(input.numbers[label]) or '"?"' end
    return '#ref(<' .. found .. '>, supplement: none)'
  end)
  return (body:gsub(input.key .. '(%d+)', function(n)  -- code between other words
    local i = input.items[tonumber(n)]
    return i and i.text and quoted(i.text):sub(2, -2) or '?'
  end))
end

function L.open(d)
  for _, i in ipairs(input.items) do
    if i.in_math then C.wanted[input.alias[i.labels[1]] or i.labels[1]] = true end
  end
  for name in pairs(input.keys) do C.labels[name] = 'cite' end  -- a label must not have the name of a source
  return d:walk{Header = header, Blocks = block_item}:walk{Code = inline_item, Cite = cite, Link = function(l)
    local i = item(l.target:sub(2))
    if i then l.target = '#' .. (input.alias[i.labels[1]] or i.labels[1]); l.attributes['x-form'] = 'text'; return l end
  end}
end

-- References ---------------------------------------------------------------------------------------

function L.link(out, x, after)
  local form = x.attributes['x-form']
  local label = C.by_id[x.target:sub(2)]
  local kind = label and C.labels[label]
  if not label then
    if form == 'text' then issue('link_target'); return out:extend(x.content) end
    return out:insert(raw(mark('reference', x.target:sub(2))))
  end
  local target = '<' .. label .. '>'
  if form == 'text' then return out:insert(raw('#link(' .. target .. ')[' .. inline(x.content) .. ']')) end
  if form == 'page' then return out:insert(raw('#ref(' .. target .. ', form: "page", supplement: none)')) end
  if kind == 'plain' or form == 'name' and kind == 'sec' then
    return out:insert(raw('#link(' .. target .. ')[' .. inline(C.by_id['text:' .. x.target:sub(2)] or {pandoc.Str(label)}) .. ']'))
  end
  if form == 'full' then return out:insert(C.reference(label, false)) end
  if whole[x.target:sub(2)] then  -- (\ref{eq}) has its brackets already
    local last = out[#out]
    if last and last.t == 'Str' and last.text:match('%($') and after and after.t == 'Str' and after.text:match('^%)') then
      out[#out] = pandoc.Str(last.text:sub(1, -2)); after.text = after.text:sub(2)
    end
    return out:insert(C.reference(label, true))
  end
  if form == 'equation' then out:insert(pandoc.Str('(')); out:insert(C.reference(label, true)); return out:insert(pandoc.Str(')')) end
  out:insert(C.reference(label, true))
end

-- Floats and theorems ------------------------------------------------------------------------------

local KIND = {image = 'fig', table = 'tbl', algorithm = 'alg', code = 'code'}
function L.target(d)  -- the label of a float or theorem
  local i = item(d.classes[1])
  if i and i.label and i.label ~= '' and C.wanted[i.label] and not C.by_id[i.label] then
    local open = i.type == 'theorem' and i.kind == '' or i.type == 'float' and not i.numbered
    d.attributes['x-label'] = C.new_label(i.label, open and 'plain' or KIND[i.kind] or i.type)
  end
  return d
end

local function parts(d)
  local caption, rest = {}, pandoc.Blocks{}
  for _, b in ipairs(d.content) do
    if b.t == 'Div' and b.classes[1] == input.key .. 't' then caption = b.content else rest:insert(b) end
  end
  return C.prepare(pandoc.Div(caption)).content, rest
end

local SPACE = {Space = true, SoftBreak = true, LineBreak = true}
local function only_images(b)
  if b.t ~= 'Para' and b.t ~= 'Plain' then return end
  local out = {}
  for _, x in ipairs(b.content) do
    if x.t == 'Image' then out[#out + 1] = x elseif not SPACE[x.t] then return end
  end
  return #out > 0 and out
end

local function picture(i)
  local call, text = C.image_call(i)
  return call or '[' .. inline{text} .. ']'
end

local function columns(widths)  -- how many pictures stand side by side
  local n, first = #widths, tonumber((widths[1] or ''):match('^(%d+)%%$'))
  if first and first < 95 then return math.max(1, math.min(n, 100 // first)) end
  return n <= 3 and n or n == 4 and 2 or 3
end

local function call_table(t)
  local rows = #t.head.rows
  for _, b in ipairs(t.bodies) do rows = rows + #b.body end
  if rows > 25 then C.long_table = true end
  if #t.colspecs > 7 then L.used.small = true end
  t.caption.long, t.identifier = {}, ''
  return C.shapes.Table(t).text:gsub('^#', ''):gsub('%s+$', '')
end

local function sub_figure(d)
  local caption, rest = parts(d)
  L.used.sub = true
  local label = d.attributes['x-label'] and ' <' .. d.attributes['x-label'] .. '>' or ''
  local images = #rest == 1 and only_images(rest[1])
  if images and #images == 1 then images[1].attributes.width = '100%' end
  local body = images and #images == 1 and picture(images[1]) or C.content(C.prepare(pandoc.Div(rest)).content)
  return '#subfigure(' .. body .. (#caption > 0 and ', caption: ' .. C.content(caption) or '') .. ')' .. label
end

local function float(d, i)
  local caption, rest = parts(d)
  local cells, widths, other = {}, {}, false
  for _, b in ipairs(rest) do
    local images, inner = only_images(b), b.t == 'Div' and item(b.classes[1])
    if images then for _, x in ipairs(images) do cells[#cells + 1] = x; widths[#widths + 1] = x.attributes.width or '' end
    elseif inner and inner.type == 'sub' then cells[#cells + 1] = b; widths[#widths + 1] = '' else other = true end
  end
  local body, tall = nil, #str(pandoc.Div(caption)) > 700
  if other or #cells == 0 then
    if #rest == 1 and rest[1].t == 'Table' then body = call_table(rest[1])
    else
      local all = pandoc.Blocks(rest):map(function(b) return b.t == 'Table' and rawblock('#' .. call_table(b)) or b end)
      body = C.content(C.prepare(pandoc.Div(all)).content)
    end
  elseif #cells == 1 and cells[1].t == 'Image' then body = picture(cells[1])
  else
    local n, out = columns(widths), {}
    tall = tall or #cells > n
    for _, x in ipairs(cells) do
      if x.t == 'Image' then x.attributes.width = nil; out[#out + 1] = picture(x) else out[#out + 1] = '[' .. sub_figure(x) .. ']' end
    end
    body = 'grid(columns: ' .. n .. ', gutter: 1em, align: bottom,\n  ' .. table.concat(out, ',\n  ') .. ')'
  end
  local args = {C.indent(body)}
  if i.kind == 'algorithm' then
    args[1] = 'align(left' .. (body:match('^%[') and ')' .. args[1] or ', ' .. args[1] .. ')')
    args[2] = 'kind: "algorithm"'; args[3] = 'supplement: [' .. input.words.algorithm .. ']'
  else args[2] = 'kind: ' .. (i.kind == 'code' and 'raw' or i.kind) end
  if (i.kind == 'image' or i.kind == 'table') and body:match('^' .. i.kind .. '%(') then args[2] = nil end
  if not i.numbered then args[#args + 1] = 'numbering: none' end
  if #caption > 0 then args[#args + 1] = 'caption: ' .. C.indent(C.content(caption)) end
  local label = d.attributes['x-label'] and ' <' .. d.attributes['x-label'] .. '>' or ''
  local text = '#figure(\n  ' .. table.concat(args, ',\n  ') .. ',\n)' .. label
  -- what does not fit on a page would be cut off
  if tall and i.kind == 'image' then text = '#[\n  #show figure: set block(breakable: true)\n  ' .. C.indent(text) .. '\n]' end
  return rawblock(text)
end

local function theorem(d, i)
  local title, rest = parts(d)
  L.used.theorem = true
  if i.kind ~= '' then L.used[i.within > 0 and 'reset' or 'free'] = true; L.kinds = L.kinds or {}; L.kinds[i.kind] = i.within end
  local args = {'[' .. inline{pandoc.Str(i.name)} .. ']'}
  if #title > 0 then args[2] = 'title: ' .. C.content(title) end
  args[#args + 1] = i.kind == '' and 'numbering: none' or 'kind: "thm-' .. i.kind .. '"'
  if i.kind ~= '' and i.within > 0 then args[#args + 1] = 'numbering: within(' .. i.within .. ', "1")' end
  local label = d.attributes['x-label'] and ' <' .. d.attributes['x-label'] .. '>' or ''
  return rawblock('#theorem(' .. table.concat(args, ', ') .. ')[\n  ' .. C.indent(C.typst(C.prepare(pandoc.Div(rest)).content)) .. '\n]' .. label)
end

function L.shape(d)
  local i = item(d.classes[1])
  if not i then return end
  if i.type == 'float' then return float(d, i), false end
  if i.type == 'theorem' then return theorem(d, i), false end
  if i.type == 'sub' then return rawblock(sub_figure(d)), false end
end

-- The first lines of the document --------------------------------------------------------------------

function L.head(out)
  local within = L.equations and math.tointeger(input.within) or 0
  local levels, reset = {}, {}
  if L.equations then
    out[#out + 1] = '#set math.equation(numbering: ' .. (within > 0 and 'within(' .. within .. ', "(1)")' or '"(1)"') .. ')'
    if within > 0 then levels[within] = {'math.equation'} end
  end
  for kind, level in pairs(L.kinds or {}) do
    if level > 0 then levels[level] = levels[level] or {}; table.insert(levels[level], 'figure.where(kind: "thm-' .. kind .. '")') end
  end
  for level, list in pairs(levels) do
    table.sort(list)
    for k, x in ipairs(list) do list[k] = 'counter(' .. x .. ').update(0)' end
    reset[#reset + 1] = '#show heading.where(level: ' .. level .. '): it => { ' .. table.concat(list, '; ') .. '; it }'
  end
  if #reset > 0 then
    table.sort(reset)
    table.insert(out, 1, [[
// Numbers that start again in each section or chapter, such as (2.1).
#let within(level, pattern) = n => {
  let last = query(selector(heading).before(here())).filter(h => h.numbering != none)
  let before = if last != () { numbering(last.last().numbering, ..counter(heading).at(last.last().location()).slice(0, calc.min(level, last.last().level))) + "." }
  pattern.replace("1", before + str(n))
}]])
    for _, line in ipairs(reset) do out[#out + 1] = line end
  end
  if L.used.small then out[#out + 1] = '#show figure.where(kind: table): set text(size: 0.8em)' end
  if L.used.sub then out[#out + 1] = [[
#let subfigure(body, caption: none) = figure(body, caption: caption, kind: "sub", supplement: []] .. input.words.figure .. [[], numbering: n => numbering("1a", counter(figure.where(kind: image)).get().first(), n))
#show figure.where(kind: image): it => { counter(figure.where(kind: "sub")).update(0); it }
#show figure.caption.where(kind: "sub"): it => [(#context it.counter.display("a")) #it.body] ]] end
  if L.used.theorem then out[#out + 1] = [[
#let theorem(name, title: none, kind: "theorem", numbering: "1", body) = figure(kind: kind, supplement: name, numbering: numbering, align(left, block(width: 100%)[
  *#name#if numbering != none [ #context counter(figure.where(kind: kind)).display(numbering)]#if title != none [ (#title)].* #body
]))
#show figure: set block(breakable: true)]] end
end

return L
