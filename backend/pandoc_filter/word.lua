-- What only Word files need.
local C = ...
local utils = pandoc.utils
local str = utils.stringify
local rawblock = C.rawblock

local function display_only(p)
  local m, number, extra
  for _, i in ipairs(p.content) do
    if i.t == 'Math' and not m then m = i
    elseif i.t == 'Str' and m and not number and i.text:match('^%([%dA-Z][%d.%-]*%a?%)$') then number = i.text
    elseif i.t ~= 'Space' and i.t ~= 'SoftBreak' then extra = true end
  end
  if m and not extra then return m, number end
end

-- Word: equation and number sit in a paragraph with tabs or in a table with one row.
local function word_equation(b)
  if b.t == 'Para' or b.t == 'Plain' then
    local m, number = display_only(b)
    if m and number then return m, number end
  elseif b.t == 'Table' and #b.caption.long == 0 then
    local all = pandoc.List{}
    all:extend(b.head.rows); for _, x in ipairs(b.bodies) do all:extend(x.body) end
    if #all ~= 1 or #all[1].cells > 3 then return end
    local m, number
    for _, c in ipairs(all[1].cells) do
      local text = str(pandoc.Div(c.contents)):gsub('[%s\194\160]', '')
      if text:match('^%([%dA-Z][%d.%-]*%a?%)$') then
        if number then return end
        number = text
      elseif #c.contents == 1 and c.contents[1].content then
        local x = display_only(c.contents[1])
        if not x or m then return end
        m = x
      elseif text ~= '' then return end
    end
    if m and number then return m, number end
  end
end

local function tighten(l)  -- Word has no tight lists: every item is a paragraph
  for _, item in ipairs(l.content) do
    local paras = 0
    for _, b in ipairs(item) do if b.t == 'Para' then paras = paras + 1 elseif b.t ~= 'BulletList' and b.t ~= 'OrderedList' then return end end
    if paras > 1 then return end
  end
  l.content = l.content:map(function(item)
    return item:map(function(b) return b.t == 'Para' and pandoc.Plain(b.content) or b end)
  end)
  return l
end

-- Word stores citations under numbers or web addresses. Name them like a person would: smith2020.
local function readable_keys(references, blocks)
  local names, keys = {}, {}
  for _, r in ipairs(references) do
    local author = utils.type(r.author) == 'List' and r.author[1] or r.author
    local family = author and str(type(author) == 'table' and author.family or author) or ''
    local key = pandoc.text.lower((family:gsub('[^A-Za-z0-9\128-\255]', ''))) .. (str(r.issued or ''):match('%d%d%d%d') or '')
    if not key:match('^[%a\128-\255]') then key = 'ref' .. key end
    local base, n = key, 0
    while keys[key] do n = n + 1; key = base .. '-' .. n end
    keys[key] = true; names[str(r.id)] = key; r.id = key
  end
  return blocks:walk{Cite = function(c)
    c.citations = c.citations:map(function(x) x.id = names[x.id] or x.id; return x end)
    return c
  end}
end

-- Paragraph and text styles of Word: only the table of contents matters.
local function word_styles(blocks)
  local last
  blocks = blocks:walk{traverse = 'topdown', Blocks = function(list)
    local out = pandoc.Blocks{}
    for _, b in ipairs(list) do
      local style = b.t == 'Div' and (b.attributes['custom-style'] or ''):lower() or ''
      local kind = (style:match('^toc') or style:match('^verzeichnis %d')) and 'toc' or style == 'table of figures' and 'figures'
      if not kind then out:insert(b); last = nil
      elseif kind ~= last then
        last = kind
        local of = str(b):match('^%s*[Tt]ab') and 'table' or 'image'
        out:insert(rawblock(kind == 'toc' and '#outline()' or '#outline(title: none, target: figure.where(kind: ' .. of .. '))'))
      end
    end
    return out
  end}
  return blocks:walk{Div = function(v) if v.attributes['custom-style'] then return v.content end end,
                     Span = function(s) if s.attributes['custom-style'] then return s.content end end}
end

return {equation = word_equation, tighten = tighten, readable_keys = readable_keys, styles = word_styles}
