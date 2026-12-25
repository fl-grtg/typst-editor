-- Our Pandoc filter for the file import (backend/convert.py): turns the parsed document into plain Typst that
-- reads like written by hand. Pandoc's own output is right but noisy: it labels every heading, wraps every table
-- in a figure and hides equation numbers.
--
-- Reads input.json, writes output.json and images/ in the working folder, nothing else. Every value that comes
-- from the document is hostile. Filters are not limited by Pandoc's --sandbox, so pandoc.read always gets the
-- empty environment {} and pandoc.mediabag.fetch only ever sees data: URLs.
local utils = pandoc.utils
local str = utils.stringify

local folder = pandoc.path.directory(PANDOC_SCRIPT_FILE)
local C = dofile(pandoc.path.join{folder, 'common.lua'})
local function part(name) return assert(loadfile(pandoc.path.join{folder, name}))(C) end
local formulas, image_call, html, word = part 'formulas.lua', part 'images.lua', part 'html.lua', part 'word.lua'
local input, issue, quoted, typst, inline, raw, rawblock, trim =
  C.input, C.issue, C.quoted, C.typst, C.inline, C.raw, C.rawblock, C.trim
local formula = formulas.formula

local labels, by_id = {}, {}       -- label -> kind; id in the source -> label
local wanted = {}                  -- ids that a link or reference points at
local number_headings, number_equations = false, false

local function indent(s) return (s:gsub('\n([^\n])', '\n  %1')) end

-- Content between brackets: on one line, or indented below when it has several paragraphs.
local function content(blocks)
  if #blocks == 0 then return '[]' end
  if #blocks == 1 and (blocks[1].t == 'Plain' or blocks[1].t == 'Para') then
    return '[' .. inline(blocks[1].content) .. ']'
  end
  return '[\n  ' .. indent(typst(blocks)) .. '\n]'
end

-- Labels -----------------------------------------------------------------------------------------

local function new_label(id, kind, name)
  local base = (name or id):gsub('[^A-Za-z0-9_:%.%-\128-\255]', '-'):gsub('[:%.]+$', '')
  if base == '' then base = kind end
  local label, n = base, 1
  while labels[label] do n = n + 1; label = base .. '-' .. n end
  labels[label] = kind
  if by_id[id] then issue('duplicate_label') else by_id[id] = label end
  return label
end

local function math_inline(tex)
  local body = formula(tex)
  if body then return raw('$' .. body .. '$') end
  issue('formula'); return pandoc.Code(tex)
end

-- number: nil = unnumbered, true = counted by Typst, string = the number typed in the source
local function math_block(tex, number, label)
  local body = formula(tex)
  if not body then issue('formula'); return pandoc.Code(tex) end
  local s = '$ ' .. body .. ' $'
  if type(number) == 'string' then
    s = '#math.equation(block: true, numbering: _ => ' .. quoted(number) .. ', ' .. s .. ')'
  elseif not number and number_equations then
    s = '#math.equation(block: true, numbering: none, ' .. s .. ')'
  end
  return raw(s .. (label and ' <' .. label .. '>' or ''))
end

-- Captions and typed numbers ---------------------------------------------------------------------

local CAPTION = {table = 'tbl', tab = 'tbl', tabelle = 'tbl', tableau = 'tbl', tabla = 'tbl', tabella = 'tbl',
                 figure = 'fig', fig = 'fig', abbildung = 'fig', abb = 'fig', figura = 'fig', bild = 'fig'}

-- Remove the first n bytes of the text of an inline list.
local function drop(list, n)
  while n > 0 and #list > 0 do
    local x = list[1]
    if x.t == 'Str' then
      if #x.text > n then x.text = x.text:sub(n + 1); list[1] = x; return end
      n = n - #x.text; list:remove(1)
    elseif x.t == 'Space' or x.t == 'SoftBreak' or x.t == 'LineBreak' then n = n - 1; list:remove(1)
    elseif x.content then
      local size = #str(x)
      if size > n then local c = x.content; drop(c, n); x.content = c; list[1] = x; return end
      n = n - size; list:remove(1)
    else return end
  end
end

-- Take "Table 3." off a caption; returns the blocks, the bookmark id and the typed number.
local function clean_caption(blocks, kind)
  local id
  blocks = pandoc.Blocks(blocks):walk{Span = function(s)
    if s.identifier ~= '' then id = id or s.identifier; return s.content end
  end}
  local number, first = nil, blocks[1]
  if first and first.content then
    local text = str(first)
    local word, gap, num = text:match('^%s*(%a+)(%.?[%s\194\160]+)(%u?%.?%d[%d.%-]*)')
    if word and CAPTION[word:lower()] == kind then
      number = num:gsub('[.%-]+$', '')
      local size = #text:match('^%s*') + #word + #gap + #number
      local rest = text:sub(size + 1)
      local sep = rest:match('^%s*[.:|)]') or rest:match('^%s*\226\128[\147\148]') or rest:match('^%s+%-%s') or ''
      if rest == '' or sep ~= '' or rest:match('^%s') then
        local c = first.content; drop(c, size + #sep); first.content = trim(c); blocks[1] = first
      else number = nil end
    end
  end
  return blocks:filter(function(b) return not b.content or #b.content > 0 end), id, number
end

-- Tables and figures -----------------------------------------------------------------------------

local ALIGN = {AlignLeft = 'left', AlignRight = 'right', AlignCenter = 'center', AlignDefault = 'auto'}

local function cell(c)
  local args = {}
  if c.col_span > 1 then args[#args + 1] = 'colspan: ' .. c.col_span end
  if c.row_span > 1 then args[#args + 1] = 'rowspan: ' .. c.row_span end
  local body = content(c.contents)
  if #args == 0 then return body end
  return 'table.cell(' .. table.concat(args, ', ') .. ')' .. body
end

local function rows(list, out)
  for _, r in ipairs(list) do
    local cells = {}
    for _, c in ipairs(r.cells) do cells[#cells + 1] = cell(c) end
    if #cells > 0 then out[#out + 1] = '  ' .. indent(table.concat(cells, ', ')) .. ',' end
  end
end

local function table_call(t)
  local out, align, plain = {'table('}, {}, true
  out[2] = '  columns: ' .. #t.colspecs .. ','
  for _, c in ipairs(t.colspecs) do
    local a = ALIGN[c[1]] or 'auto'
    if a ~= 'auto' then plain = false end
    align[#align + 1] = a
  end
  if not plain then
    out[#out + 1] = '  align: ' .. (#align == 1 and align[1] or '(' .. table.concat(align, ', ') .. ')') .. ','
  end
  local head = {}
  rows(t.head.rows, head)
  if #head == 1 then out[#out + 1] = '  table.header(' .. head[1]:sub(3, -2) .. '),'
  elseif #head > 1 then out[#out + 1] = '  table.header(\n  ' .. indent(table.concat(head, '\n')) .. '\n  ),' end
  for _, b in ipairs(t.bodies) do rows(b.head, out); rows(b.body, out) end
  rows(t.foot.rows, out)
  out[#out + 1] = ')'
  return table.concat(out, '\n')
end

local count = {tbl = 0, fig = 0}
local function figure(call, caption, id, typed, kind)
  count[kind] = count[kind] + 1
  if typed and typed ~= tostring(count[kind]) then issue('renumbered') end
  local label = ''
  if id and wanted[id] then label = ' <' .. by_id[id] .. '>' end
  local cap = #caption > 0 and '  caption: ' .. indent(content(caption)) .. ',\n' or ''
  return rawblock('#figure(\n  ' .. indent(call) .. ',\n' .. cap .. ')' .. label)
end

local function render_table(t)
  if #t.caption.long == 0 and not wanted[t.identifier] then return rawblock('#' .. table_call(t)) end
  return figure(table_call(t), t.caption.long, t.identifier, t.attributes['x-typed'], 'tbl')
end

local function image_box(i)
  local call, text = image_call(i)
  return call and raw('#box(' .. call .. ')') or text
end

local function render_figure(f)
  local pictures, other = {}, false
  for _, b in ipairs(f.content) do
    if b.t == 'Plain' or b.t == 'Para' then
      for _, i in ipairs(b.content) do
        if i.t == 'Image' then pictures[#pictures + 1] = i elseif i.t ~= 'Space' and i.t ~= 'SoftBreak' then other = true end
      end
    else other = true end
  end
  if #pictures == 1 and not other then
    local i = pictures[1]
    local call, text = image_call(i)
    return figure(call or '[' .. inline{text} .. ']', f.caption.long, f.identifier, f.attributes['x-typed'], 'fig')
  end
  local inner = pandoc.Div(f.content):walk{Image = image_box, Table = function(t) return rawblock('#' .. table_call(t)) end}
  return figure(content(inner.content), f.caption.long, f.identifier, f.attributes['x-typed'], 'fig')
end

-- Numbering --------------------------------------------------------------------------------------

-- Headings with typed numbers ("2.1 Method") get Typst's numbering when it gives the same numbers.
local function heading_numbers(blocks)
  local found, plain, seen, same = {}, 0, {}, true
  blocks:walk{traverse = 'topdown', Header = function(h)
    local typed = str(h):match('^(%d[%d.]*)%s') or str(h):match('^(%d[%d.]*)\194\160')
    if not typed then plain = plain + 1; return nil, false end
    for l = h.level + 1, 9 do seen[l] = nil end
    seen[h.level] = (seen[h.level] or 0) + 1
    local expect = {}
    for l = 1, h.level do expect[l] = tostring(seen[l] or 0) end
    if typed:gsub('%.$', '') ~= table.concat(expect, '.') then same = false end
    found[#found + 1] = typed
    return nil, false
  end}
  number_headings = same and #found >= 2 and plain <= #found
end

-- Lists ------------------------------------------------------------------------------------------

local MARK = {Decimal = '1', DefaultStyle = '1', Example = '1', LowerAlpha = 'a', UpperAlpha = 'A', LowerRoman = 'i', UpperRoman = 'I'}
local DELIM = {Period = {'', '.'}, DefaultDelim = {'', '.'}, OneParen = {'', ')'}, TwoParens = {'(', ')'}}
local enum_pattern

-- One numbering for all lists when every level always looks the same, as in Word's 1. a. i.
local function list_numbers(blocks)
  local marks, delim, same = {}, nil, true
  local function visit(bs, depth)
    for _, b in ipairs(bs) do
      if b.t == 'OrderedList' then
        local m, d = MARK[b.style] or '1', DELIM[b.delimiter] and b.delimiter or 'Period'
        if d == 'DefaultDelim' then d = 'Period' end
        if (marks[depth] or m) ~= m or (delim or d) ~= d then same = false end
        marks[depth] = m; delim = d
        for _, item in ipairs(b.content) do visit(item, depth + 1) end
      elseif b.t == 'BulletList' then for _, item in ipairs(b.content) do visit(item, depth) end
      elseif b.t == 'BlockQuote' or b.t == 'Div' then visit(b.content, depth) end
    end
  end
  visit(blocks, 1)
  if same and #marks > 0 then
    enum_pattern = DELIM[delim][1] .. table.concat(marks) .. DELIM[delim][2]
  end
end

local function render_enum(l)
  if not enum_pattern then return end
  local start = l.start
  l.listAttributes = pandoc.ListAttributes(1, 'DefaultStyle', 'DefaultDelim')
  if start == 1 then return l end
  return rawblock((typst{l}:gsub('^%+ ', start .. '. ', 1)))
end

-- Links, references, citations -------------------------------------------------------------------

local cited, declared = false, false
local function after_ref(n)  -- can @label stand directly before this inline?
  return not n or n.t == 'Space' or n.t == 'SoftBreak' or n.t == 'LineBreak' or n.t == 'Str' and n.text:match('^[,;)!?]') or n.t == 'Str' and n.text:match('^[.:]$')
end

local function reference(label, number_only, nxt)
  if number_only then return raw('#ref(<' .. label .. '>, supplement: none)' .. (after_ref(nxt) and '' or ';')) end
  if after_ref(nxt) and label:match('^[%w_][%w_:%.%-]*$') then return raw('@' .. label) end
  return raw('#ref(<' .. label .. '>);')
end

local function link(out, x, nxt)
  local id = x.target:sub(2); local label = by_id[id]; local kind = label and labels[label]
  if not label then
    if id ~= '' then issue('link_target') end
    return out:extend(x.content)
  end
  local text = str(x)
  local word_ = text:match('^(%a+)%.?[%s\194\160]+%d[%d.]*$')
  if kind ~= 'sec' and word_ and CAPTION[word_:lower()] == kind then return out:insert(reference(label, false, nxt)) end
  if kind ~= 'sec' and text:match('^%d[%d.]*$') then return out:insert(reference(label, true, nxt)) end
  x.target = '#' .. label; x.attr = pandoc.Attr(); out:insert(x)
end

local function cite(out, x, nxt)
  local first, known = x.citations[1], true
  for _, c in ipairs(x.citations) do if not input.keys[c.id] then known = false end end
  if known then cited = true; return out:insert(x) end
  local label = #x.citations == 1 and by_id[first.id]
  if label and labels[label] ~= 'sec' then return out:insert(reference(label, first.mode == 'SuppressAuthor', nxt)) end
  if label then return out:insert(raw('#link(<' .. label .. '>)[' .. inline(by_id['text:' .. first.id]) .. ']')) end
  if declared or first.mode ~= 'AuthorInText' then issue('citation') end
  out:extend(x.content)
end

-- _text_ and *text* instead of functions, where the marks stand at the edge of a word. Never next to a slash:
-- /* would start a comment that hides the rest of the document.
local MARKUP = {Emph = '_', Strong = '*'}
local GAP = {Space = true, SoftBreak = true, LineBreak = true}
local function marked(out, x, prev, nxt)
  local mark, c = MARKUP[x.t], x.content
  local ok = #c > 0 and not GAP[c[1].t] and not GAP[c[#c].t]
    and (not prev or GAP[prev.t] or prev.t == 'Str' and prev.text:match('[%(,;:]$'))
    and (not nxt or GAP[nxt.t] or nxt.t == 'Str' and nxt.text:match('^[%),.;:!?]'))
    and not (c[#c].t == 'RawInline' and c[#c].text:match('^@'))
    and not (c[1].t == 'Str' and c[1].text:match('^/')) and not (c[#c].t == 'Str' and c[#c].text:match('/$'))
  if ok then for _, y in ipairs(c) do if y.t == x.t or y.t == 'RawInline' and y.text == mark then ok = false end end end
  if not ok then return out:insert(x) end
  out:insert(raw(mark)); out:extend(c); out:insert(raw(mark))
end

-- Links, citations and spans first: some leave only their content behind, and marked() has to see its real neighbours.
local function unwrap(list)
  local out = pandoc.Inlines{}
  for k, x in ipairs(list) do
    local kind = x.t
    if kind == 'Link' and x.target:match('^#') then link(out, x, list[k + 1])
    elseif kind == 'Cite' then cite(out, x, list[k + 1])
    elseif kind == 'Span' and x.classes:includes('x-equation') then
      out:insert(math_block(x.attributes['x-tex'], number_equations or x.attributes['x-number'], by_id[x.identifier]))
    elseif kind == 'Span' and not x.classes:includes('mark') then out:extend(x.content)
    else out:insert(x) end
  end
  return out
end

-- Everything else inside a paragraph, in one pass: each walk over a long document costs half a second.
local PLAIN = {Str = true, Space = true, SoftBreak = true, LineBreak = true, Code = true, RawInline = true}
local function inlines(list)
  local work, before = false, nil
  for _, x in ipairs(list) do
    local kind = x.t
    if not PLAIN[kind] or kind == 'Str' and (before == 'Str' or input.kind == 'docx' and x.text:find('["\']')) then work = true; break end
    before = kind
  end
  if not work then return end
  local out = pandoc.Inlines{}
  for k, x in ipairs(list) do
    local kind = x.t
    if kind == 'Str' then
      if input.kind == 'docx' and x.text:find("'", 1, true) then  -- inside a word it is an apostrophe
        x.text = x.text:gsub("([%a\128-\255])'([%a\128-\255])", '%1\u{2019}%2')
      end
      if input.kind == 'docx' and x.text:find('"', 1, true) then  -- a typed " becomes the quote of the language
        for text, quote in x.text:gmatch('([^"]*)("?)') do
          if text ~= '' then out:insert(pandoc.Str(text)) end
          if quote ~= '' then out:insert(raw('"')) end
        end
      else out:insert(x) end
    elseif MARKUP[kind] then marked(out, x, list[k - 1], list[k + 1])
    elseif kind == 'Math' then out:insert(x.mathtype == 'DisplayMath' and math_block(x.text) or math_inline(x.text))
    else out:insert(x) end
  end
  -- One word in two pieces, such as "/" and "/b", would be escaped separately and become a comment together.
  local joined, last = pandoc.Inlines{}, nil
  for _, x in ipairs(out) do
    if x.t == 'Str' and last and last.t == 'Str' then last = pandoc.Str(last.text .. x.text); joined[#joined] = last
    else joined:insert(x); last = x end
  end
  return joined
end

-- Title ------------------------------------------------------------------------------------------

local KNOWN = {title = 1, subtitle = 1, author = 1, date = 1, abstract = 1, lang = 1, keywords = 1, bibliography = 1, references = 1,
               nocite = 1, csl = 1, ['link-citations'] = 1, ['number-sections'] = 1, ['abstract-title'] = 1}

local function meta_inlines(v)
  local t = utils.type(v)
  if t == 'Inlines' then return v end
  if t == 'Blocks' then return utils.blocks_to_inlines(v) end
  if t == 'string' then return pandoc.Inlines(v) end
  if t == 'table' and v.name then return meta_inlines(v.name) end
  return pandoc.Inlines{}
end
local function meta_list(v)
  if v == nil then return {} end
  local out = {}
  for _, x in ipairs(utils.type(v) == 'List' and v or {v}) do
    local i = trim(meta_inlines(x)); if #i > 0 then out[#out + 1] = i end
  end
  return out
end

-- Title, author and abstract contain links, images and mentions like the text. They stand in front of it as Div
-- blocks while the filters run, and title_block() takes them out again.
local FRONT = {'title', 'subtitle', 'author', 'date', 'abstract'}
local function front_matter(meta)
  local names, divs = {}, pandoc.Blocks{}
  for _, name in ipairs(FRONT) do
    local list = meta_list(meta[name])
    if name == 'abstract' and utils.type(meta.abstract) == 'Blocks' then list = {meta.abstract} end
    for k, x in ipairs(list) do
      if k == 1 or name ~= 'title' then
        names[#names + 1] = name; divs:insert(pandoc.Div(name ~= 'abstract' and pandoc.Plain(x) or utils.type(x) == 'Blocks' and x or pandoc.Para(x)))
      end
    end
  end
  return names, divs
end

-- What the document contains. A walk that looks at every word takes half a second per megabyte, so each step
-- below runs only if there is something for it.
local has = {}
local function see(x) has[x.t] = true end

-- Attributes that start with x- are notes between our own steps. A file must not set them.
local function no_notes(x)
  has[x.t] = true
  local changed = false
  for k in pairs(x.attributes) do if k:match('^x%-') then x.attributes[k] = nil; changed = true end end
  if x.classes:find_if(function(c) return c:match('^x%-') end) then
    x.classes = x.classes:filter(function(c) return not c:match('^x%-') end); changed = true
  end
  if changed then return x end
end

local function title_block(meta, front, blocks)
  local authors, keywords = meta_list(meta.author), meta_list(meta.keywords)
  local set, head = {}, {}
  local function strings(list)
    local out = {}
    for _, i in ipairs(list) do out[#out + 1] = quoted(str(i)) end
    return #out == 1 and out[1] or '(' .. table.concat(out, ', ') .. ')'
  end
  if front.title[1] then set[#set + 1] = 'title: [' .. inline(front.title[1][1].content) .. ']'; head[1] = '#title()' end
  if #authors > 0 then set[#set + 1] = 'author: ' .. strings(authors) end
  if #keywords > 0 then set[#set + 1] = 'keywords: ' .. strings(keywords) end
  local function lines(name)
    local all = {}
    for _, b in ipairs(front[name]) do all[#all + 1] = inline(b[1].content) end
    return all
  end
  for _, line in ipairs(lines 'subtitle') do head[#head + 1] = line end
  if #authors > 0 then head[#head + 1] = table.concat(lines 'author', ', ') end
  for _, line in ipairs(lines 'date') do head[#head + 1] = line end
  local out = {}
  if #set > 0 then out[#out + 1] = '#set document(' .. table.concat(set, ', ') .. ')' end
  local lang, region = (input.lang or meta.lang and str(meta.lang) or ''):match('^([A-Za-z][A-Za-z][A-Za-z]?)%f[^A-Za-z][-_]?([A-Za-z]?[A-Za-z]?)')
  if lang then
    out[#out + 1] = '#set text(lang: "' .. lang:lower() .. '"' .. (region and #region == 2 and ', region: "' .. region:upper() .. '"' or '') .. ')'
  end
  if number_headings then out[#out + 1] = '#set heading(numbering: "1.1")' end
  if number_equations then out[#out + 1] = '#set math.equation(numbering: "(1)")' end
  if enum_pattern and enum_pattern ~= '1.' and not enum_pattern:match('^1+%.$') then out[#out + 1] = '#set enum(numbering: ' .. quoted(enum_pattern) .. ')' end
  local result = pandoc.Blocks{}
  if #out > 0 then result:insert(rawblock(table.concat(out, '\n'))) end
  if #head > 0 then result:insert(rawblock('#align(center)[\n  ' .. table.concat(head, '\n\n  ') .. '\n]')) end
  for k, a in ipairs(front.abstract) do
    if k == 1 then result:insert(pandoc.Para{pandoc.Strong{pandoc.Str('Abstract')}}) end
    result:extend(a)
  end
  result:extend(blocks)
  for k in pairs(meta) do if not KNOWN[k] then issue('metadata') end end
  return result
end

local REFERENCES = {references = 1, bibliography = 1, ['works cited'] = 1, literatur = 1, literaturverzeichnis = 1,
                    quellen = 1, quellenverzeichnis = 1, ['références'] = 1, bibliographie = 1, ['bibliografía'] = 1, bibliografia = 1}
local reference_heading  -- index of the heading above the references, counted in the finished blocks

local function add_bibliography(blocks, source)
  local at
  for k, b in ipairs(blocks) do if b.t == 'RawBlock' and b.text == reference_heading then at = k end end
  local empty = at and (not blocks[at + 1] or blocks[at + 1].t == 'RawBlock' and blocks[at + 1].text:match('^=+ '))
  if empty then blocks:insert(at + 1, rawblock('#bibliography(' .. source .. ', title: none, style: "apa")'))
  else
    if at then issue('references_twice') end  -- typed list and generated one
    blocks:insert(rawblock('#bibliography(' .. source .. ', style: "apa")'))
  end
  return blocks
end

-- The document -----------------------------------------------------------------------------------

function Pandoc(d)
  local meta, blocks = d.meta, d.blocks
  declared = meta.bibliography ~= nil or input.bibliography ~= ''
  for path in pairs(input.files) do
    if path:sub(1, #input.folder + 1) == input.folder .. '/' then path = path:sub(#input.folder + 2) end
    C.taken[path:lower()] = true
  end
  local names, divs = front_matter(meta)
  divs:extend(blocks); blocks = divs
  if input.kind == 'docx' then blocks = word.styles(blocks) end
  local bib
  if meta.references and #meta.references > 0 then
    blocks = word.readable_keys(meta.references, blocks)
    local ok, text = pcall(pandoc.write, pandoc.Pandoc({}, {references = meta.references}), 'biblatex')
    if ok then
      bib = text
      for _, r in ipairs(meta.references) do input.keys[str(r.id)] = true end
    end
  end

  local has_html, has_raw, has_display = false, false, false
  local function look(x) has_raw = true; if x.format:match('^html') then has_html = true else has_display = true end end
  if input.kind == 'markdown' then
    blocks:walk{RawInline = look, RawBlock = look, Math = function(m) if m.mathtype == 'DisplayMath' then has_display = true end end}
    if has_html then blocks = blocks:walk{Inlines = html.inlines}:walk{Blocks = html.blocks} end
  end
  if has_raw then blocks = blocks:walk{RawInline = html.raw, RawBlock = html.raw} end
  blocks = blocks:walk{Header = no_notes, Div = no_notes, Span = no_notes, Code = no_notes, CodeBlock = no_notes, Link = no_notes, Image = no_notes,
                       Table = no_notes, Figure = no_notes, Math = see, Cite = see}
  for k, name in ipairs(names) do local b = blocks[k]; b.attributes['x-front'] = name; blocks[k] = b end
  -- Keep alternative texts as plain text, but not one that repeats the caption.
  if has.Figure then blocks = blocks:walk{Figure = function(g)
    local caption = str(g.caption.long)
    return g:walk{Image = function(i) if str(i.caption) == caption then i.caption = {} end return i end}
  end} end
  if has.Image then blocks = blocks:walk{Image = function(i) i.attributes['x-alt'] = str(i.caption); i.caption = {}; return i end} end

  local heads = 0
  blocks:walk{Header = function() heads = heads + 1 end}
  if input.kind == 'docx' and heads < 3 then  -- headings typed as bold lines
    blocks = pandoc.Blocks(blocks:map(function(b)
      if b.t == 'Para' and #b.content == 1 and b.content[1].t == 'Strong' then
        local text = str(b)
        if #text < 100 and not text:match('[%.:,;!?]$') then issue('guessed_heading'); return pandoc.Header(1, b.content[1].content) end
      end
      return b
    end))
  end
  blocks = blocks:walk{Div = function(v)
    if v.classes:includes('title') and #v.content == 1 and v.content[1].content then  -- of a > [!NOTE] box
      return pandoc.Para{pandoc.Strong(v.content[1].content)}
    end
  end, Header = function(h)
    h.content = trim(h.content:walk{Strong = function(s) return s.content end, LineBreak = function() return pandoc.Space() end})
    if #h.content == 0 then return {} end
    return h
  end}

  -- Numbered equations
  local equations, sequence = 0, true
  local function mark(m, number, id)
    equations = equations + 1
    if number and number ~= '(' .. equations .. ')' then sequence = false end
    return pandoc.Span({}, pandoc.Attr(id or '', {'x-equation'}, {['x-number'] = number or '', ['x-tex'] = m.text}))
  end
  if input.kind == 'docx' and has.Math then
    blocks = blocks:walk{traverse = 'topdown', Blocks = function(list)
      return list:map(function(b)
        local m, number = word.equation(b)
        return m and pandoc.Para{mark(m, number)} or b
      end)
    end}
  elseif has_display then blocks = blocks:walk{traverse = 'topdown', Inlines = function(list)
    local out, k = pandoc.Inlines{}, 1
    while k <= #list do  -- $$...$$ {#eq:name} as in pandoc-crossref, and \tag{1.2}
      local x, n = list[k], k + 1
      if x.t == 'Math' and x.mathtype == 'DisplayMath' then
        if list[n] and list[n].t == 'Space' then n = n + 1 end
        local id = list[n] and list[n].t == 'Str' and list[n].text:match('^{#(eq:[^%s{}]+)}$')
        local text, tags = x.text:gsub('\\tag%*?%s*{[^{}]*}', '')
        local tag = tags == 1 and '(' .. x.text:match('\\tag%*?%s*{([^{}]*)}') .. ')' or nil
        if tag then x.text = text end
        if id then k = n end
        if id or tag then x = mark(x, tag, id) end
      end
      out:insert(x); k = k + 1
    end
    return out
  end} end
  number_equations = equations > 0 and sequence
  if has.Math then
    local tex = {}
    blocks:walk{Math = function(m) tex[#tex + 1] = m.text end, Span = function(s) tex[#tex + 1] = s.attributes['x-tex'] end}
    formulas.learn(tex)
  end

  -- Captions, then everything a link can point at
  blocks = blocks:walk{Table = function(t)
    local c, id, typed = clean_caption(t.caption.long, 'tbl'); t.caption.long = c
    if id then t.identifier = id end
    t.attributes['x-typed'] = typed
    return t
  end, Figure = function(g)
    local c, id, typed = clean_caption(g.caption.long, 'fig'); g.caption.long = c
    if id then g.identifier = id end
    g.attributes['x-typed'] = typed
    return g
  end}
  if has.Link or has.Cite then blocks:walk{Link = function(l) if l.target:match('^#') then wanted[l.target:sub(2)] = true end end,
              Cite = function(c) for _, x in ipairs(c.citations) do if not input.keys[x.id] then wanted[x.id] = true end end end} end
  heading_numbers(blocks)
  local n = {tbl = 0, fig = 0}
  local function target(kind) return function(x)
    if kind ~= 'sec' then n[kind] = n[kind] + 1 end
    local id = x.identifier
    if id == '' or not wanted[id] then return end
    if by_id[id] then issue('duplicate_label'); x.identifier = ''; return x end
    local name = input.kind == 'docx' and kind ~= 'sec' and kind .. '-' .. n[kind] or nil
    x.attributes['x-label'] = new_label(id, kind, name)
    if kind == 'sec' then by_id['text:' .. id] = x.content end
    return x
  end end
  local targets = {traverse = 'topdown', Header = target('sec'), Table = target('tbl'), Figure = target('fig')}
  if equations > 0 then targets.Span = function(s)
    if not s.classes:includes('x-equation') or s.identifier == '' then return end
    if by_id[s.identifier] then issue('duplicate_label'); s.identifier = '' else new_label(s.identifier, 'eq') end
    return s
  end end
  blocks = blocks:walk(targets)

  if has.Link or has.Cite or has.Span or equations > 0 then blocks = blocks:walk{Inlines = unwrap} end
  blocks = blocks:walk{Inlines = inlines}

  -- Blocks, from the inside out
  list_numbers(blocks)
  if input.kind == 'docx' then blocks = blocks:walk{BulletList = word.tighten, OrderedList = word.tighten} end
  local shapes = {traverse = 'topdown',
    Figure = function(g) return render_figure(g), false end,
    Table = function(t)
      t = t:walk{Image = function(i) local call, text = image_call(i); return call and raw('#' .. call) or text end,
                 OrderedList = render_enum, Table = function(n) return rawblock('#' .. table_call(n)) end}
      return render_table(t), false
    end}
  if has.Image then
    shapes.Image = image_box
    shapes.Para = function(p)
      if #p.content == 1 and p.content[1].t == 'Image' then
        local call, text = image_call(p.content[1])
        return call and rawblock('#' .. call) or pandoc.Para{text}, false
      end
    end
  end
  blocks = blocks:walk(shapes)
  blocks = blocks:walk{
    OrderedList = render_enum,
    Header = function(h)
      local label = h.attributes['x-label']; label = label and '\n<' .. label .. '>' or ''
      local text = str(h)
      local function keep(b)
        if REFERENCES[pandoc.text.lower((text:gsub('^[%d.%s]+', '')))] then reference_heading = b.text end
        return b
      end
      if number_headings then
        local typed = text:match('^%d[%d.]*')
        if typed then local c = h.content; drop(c, #typed); h.content = trim(c)
        else return keep(rawblock('#heading(level: ' .. h.level .. ', numbering: none)[' .. inline(h.content) .. ']' .. label)) end
      end
      return keep(pandoc.RawBlock('typst', string.rep('=', h.level) .. ' ' .. inline(h.content) .. label))
    end}
  local front = {}
  for _, name in ipairs(FRONT) do front[name] = {} end
  blocks = blocks:walk{Div = function(v)
    local list = front[v.attributes['x-front']]
    if not list then return v.content end
    list[#list + 1] = v.content; return {}
  end}
  local source = bib and quoted(input.bib_name) or input.bibliography ~= '' and input.bibliography
  if source and (cited or meta.nocite) then blocks = add_bibliography(blocks, source)
  elseif meta.bibliography and not source then issue('bibliography_missing') end
  blocks = C.resolve(title_block(meta, front, blocks))

  local o = assert(io.open('output.json', 'wb'))
  o:write(pandoc.json.encode{issues = C.issues, images = pandoc.List(C.used), bibliography = bib or ''}); o:close()
  return pandoc.Pandoc(blocks)
end
