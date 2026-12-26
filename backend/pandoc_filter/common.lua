-- Shared by all parts of the filter: the order from input.json, the counted problems, small helpers.
local C = {issues = {}, used = {}, taken = {}, pieces = pandoc.List{}}

local f = assert(io.open('input.json', 'rb'))
C.input = pandoc.json.decode(f:read('a'), false); f:close()

function C.issue(code, n) C.issues[code] = (C.issues[code] or 0) + (n or 1) end
function C.quoted(s) return '"' .. s:gsub('[\\"]', '\\%0'):gsub('[\r\n]+', ' ') .. '"' end

-- What the paragraphs contain. Both save a walk over a long document.
local in_text = false  -- a placeholder inside a paragraph, not only in blocks of ours
local calls = false    -- an @label or #call(...) of ours inside a paragraph

-- Everything we put between our own brackets or into the document passes seal() before it is written and ends()
-- afterwards. Pandoc knows neither our brackets nor what stands next to our raw Typst.
local GAP = {Space = true, SoftBreak = true, LineBreak = true}
local function follows(n)  -- can @label stand directly before this inline?
  return not n or GAP[n.t] or n.t == 'Str' and (n.text:match('^[,;)!?]') or n.text:match('^[.:]$'))
end
local function seal(list)
  local out, first = nil, true
  for k, x in ipairs(list) do
    local kind = x.t
    if kind == 'Str' then
      if first and x.text ~= '' then
        -- At the start of a list item, a footnote or a link these would begin a list, a term or a heading.
        local mark = x.text:match('^[-+/]') or x.text:match('^=+') or x.text:match('^%d+%.')
        local rest = mark and x.text:sub(#mark + 1)
        if mark and (rest == '' or rest:byte() > 127) then
          out = out or pandoc.List(list):clone()
          out[k] = pandoc.RawInline('typst', mark:match('^%d') and mark:sub(1, -2) .. '\\.' or '\\' .. mark)
          if rest ~= '' then out[k] = pandoc.Span{out[k], pandoc.Str(rest)} end
        end
        first = false
      end
    elseif kind == 'RawInline' then
      local n, text = list[k + 1], x.text
      local label = text:match('^@(.+)$')
      if label and not follows(n) then text = '#ref(<' .. label .. '>);'
      elseif n and n.t == 'Str' and text:match('^#.*[%)%]]$') and (n.text:match('^[%(%[;]') or n.text:match('^%.[%a_\128-\255]')) then text = text .. ';' end
      if text ~= x.text then out = out or pandoc.List(list):clone(); out[k] = pandoc.RawInline('typst', text) end
      first = false
    elseif kind ~= 'Space' and kind ~= 'SoftBreak' then first = false end
    if not first and not calls then break end
  end
  return out and pandoc.Inlines(out)
end
local function last_gap(list)  -- Pandoc's writer has the problem of ends() in footnotes and terms
  local n = #list
  if n == 0 or list[n].t ~= 'LineBreak' then return end
  while n > 0 and GAP[list[n].t] do list:remove(n); n = n - 1 end
  return true
end
local function paragraph(p)
  local c = p.content
  if last_gap(c) then p.content = c; return p end
end
local WORDS = {Str = true, Space = true, SoftBreak = true}
local function link(l)  -- Typst can fail on a footnote or a second link inside a link: the footnote follows it
  local simple = true
  for _, x in ipairs(l.content) do if not WORDS[x.t] then simple = false; break end end
  if simple then return end
  local notes, inner = pandoc.Inlines{}, false
  local rest = l:walk{
    Note = function(n) notes:insert(n); return {} end,
    Link = function(x) inner = true; return x.content end,
    RawInline = function(x)
      local text = x.text:match('^#link%(<[^<>]*>%)%[(.*)%];?$')
      if text then inner = true; return pandoc.RawInline('typst', text) end
    end}
  if #notes == 0 then return inner and rest or nil end
  notes:insert(1, rest); return notes
end
local SEAL = {
  Inlines = seal, Link = link, Para = paragraph, Plain = paragraph,
  DefinitionList = function(l) for _, item in ipairs(l.content) do last_gap(item[1]) end return l end,
  Div = function(v) return v.content end,       -- Pandoc would write a block with a label of its own
  Image = function(i) return C.image(i) end,  -- no picture gets past the check
}
-- A line break at the end would escape the bracket behind it: [a \]
local function ends(text)
  local n = #text
  while true do
    while n > 0 and text:find('^%s', n) do n = n - 1 end
    local slashes = 0
    while slashes < n and text:byte(n - slashes) == 92 do slashes = slashes + 1 end
    if slashes % 2 == 0 then return text:sub(1, n) end
    n = n - 1
  end
end
function C.typst(blocks)
  return ends(pandoc.write(pandoc.Pandoc(pandoc.Blocks(blocks):walk(SEAL)), 'typst+smart', {wrap_text = 'none'}))
end

-- One call of Pandoc's writer costs a millisecond, and a long document has ten thousand cells, headings and formulas.
-- So inline() only hands out a placeholder, and resolve() writes all of them together. `mark` is random for each
-- import: nothing in the document can look like a placeholder.
local mark, waiting, written = C.input.mark, {}, {}
function C.write_all(lists)
  local out, k = {}, 1
  while k <= #lists do
    local blocks = pandoc.Blocks{}
    for n = k, math.min(k + 4999, #lists) do
      blocks:insert(pandoc.Plain(lists[n])); blocks:insert(pandoc.RawBlock('typst', mark .. '|'))
    end
    local before = #out
    for text in C.typst(blocks):gmatch('(.-)' .. mark .. '|') do out[#out + 1] = ends(text:gsub('^\n+', '')) end
    k = k + 5000
    assert(#out - before == #blocks // 2)
  end
  return out
end
function C.inline(list)
  if #list == 0 then return '' end
  waiting[#waiting + 1] = list
  return mark .. #waiting .. ';'
end
local function resolve(text)
  return (text:gsub(mark .. '(%d+);', function(n)
    n = tonumber(n)
    if type(written[n]) == 'table' then written[n] = resolve(written[n][1]) end
    return written[n]
  end))
end
function C.resolve(blocks)
  for n, text in ipairs(C.write_all(waiting)) do written[n] = {text} end
  local function fill(x) if x.format == 'typst' and x.text:find(mark, 1, true) then x.text = resolve(x.text); return x end end
  local last = {RawBlock = fill, RawInline = in_text and fill or nil}
  for name, f in pairs(SEAL) do last[name] = f end
  return blocks:walk(last)
end
-- Formulas and pictures of a LaTeX file can fail in Typst. backend/convert_tex.py puts them in place, so it can
-- replace one that does.
function C.piece(text, kind, source)
  if C.input.kind ~= 'latex' then return text end
  C.pieces:insert{text = text, kind = kind, source = source}
  return mark .. 'p' .. #C.pieces .. ';'
end
function C.raw(s)
  if s:find(mark, 1, true) then in_text = true end
  if s:find('^[@#]') then calls = true end
  return pandoc.RawInline('typst', s)
end
function C.rawblock(s) return pandoc.RawBlock('typst', s .. '\n\n') end  -- with an empty line after it
function C.trim(list)
  while #list > 0 and GAP[list[1].t] do list:remove(1) end
  while #list > 0 and GAP[list[#list].t] do list:remove(#list) end
  return list
end

return C
