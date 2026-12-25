-- HTML and raw TeX inside Markdown.
local C = ...
local utils = pandoc.utils
local str = utils.stringify
local issue, raw, rawblock = C.issue, C.raw, C.rawblock

local SELF = {br = function() return pandoc.LineBreak() end}
-- Code holds only plain text: footnotes and pictures follow it.
local function code(c)
  local rest = pandoc.Inlines{}
  local function keep(x) rest:insert(x); return {} end
  local text = str(pandoc.Inlines(c):walk{Note = keep, Image = keep})
  if text ~= '' then rest:insert(1, pandoc.Code(text)) end
  return rest
end
local PAIR = {sub = pandoc.Subscript, sup = pandoc.Superscript, b = pandoc.Strong, strong = pandoc.Strong,
              i = pandoc.Emph, em = pandoc.Emph, u = pandoc.Underline, ins = pandoc.Underline,
              s = pandoc.Strikeout, del = pandoc.Strikeout, strike = pandoc.Strikeout,
              mark = function(c) return pandoc.Span(c, {class = 'mark'}) end,
              kbd = code, code = code, tt = code}

local function is_html(x) return (x.t == 'RawInline' or x.t == 'RawBlock') and x.format:match('^html') end
local function tag_of(x) return is_html(x) and x.text:match('^%s*<(/?%a[%w]*)') end

-- Index of the tag that closes list[i], counting nested ones. `last` remembers tags that never close, so that
-- thousands of them do not each search the whole list.
local function closing(list, i, tag, last)
  if last[tag] then return end
  local depth = 0
  for j = i, #list do
    local t = tag_of(list[j]); t = t and t:lower()
    if t == tag then depth = depth + 1 elseif t == '/' .. tag then
      depth = depth - 1
      if depth == 0 then return j end
    end
  end
  last[tag] = true
end

local function parse_html(text)
  local ok, doc = pcall(pandoc.read, text, 'html', {}, {})
  return ok and doc.blocks or pandoc.Blocks{}
end

local function lost_html(x)
  if x.text:match('^%s*<!%-%-') then issue('comment') elseif not x.text:match('^%s*</') then issue('html') end
end

local function html_inlines(list)
  local out, last, i = pandoc.Inlines{}, {}, 1
  while i <= #list do
    local x = list[i]; local tag = tag_of(x); tag = tag and tag:lower()
    if not is_html(x) then out:insert(x)
    elseif tag and SELF[tag] then out:insert(SELF[tag]())
    elseif tag == 'img' then
      local found = parse_html(x.text)
      if #found > 0 then out:extend(utils.blocks_to_inlines(found)) else lost_html(x) end
    elseif tag and (PAIR[tag] or tag == 'a') then
      local j = closing(list, i, tag, last)
      if not j then lost_html(x) else
        local inner = pandoc.Inlines{}
        for k = i + 1, j - 1 do inner:insert(list[k]) end
        inner = html_inlines(inner)
        local href = tag == 'a' and x.text:match('href%s*=%s*["\']([^"\']*)["\']')
        if PAIR[tag] == code then out:extend(code(inner))
        elseif PAIR[tag] then out:insert(PAIR[tag](inner))
        elseif href then out:insert(pandoc.Link(inner, href)) else out:extend(inner) end
        i = j
      end
    else lost_html(x) end
    i = i + 1
  end
  return out
end

local function html_blocks(list)
  local out, last, i = pandoc.Blocks{}, {}, 1
  while i <= #list do
    local x = list[i]; local tag = tag_of(x); tag = tag and tag:lower()
    if not is_html(x) then out:insert(x)
    elseif tag == 'table' and closing(list, i, tag, last) then
      local j, parts = closing(list, i, tag, last), {}
      for k = i, j do
        parts[#parts + 1] = is_html(list[k]) and list[k].text
          or pandoc.write(pandoc.Pandoc{list[k]}, 'html', {html_math_method = 'mathml', wrap_text = 'none'})
      end
      out:extend(parse_html(table.concat(parts, '\n'))); i = j
    else
      local found = tag and tag:sub(1, 1) ~= '/' and x.text:find('>%s*%S') and parse_html(x.text) or {}
      if tag == 'img' then found = parse_html(x.text) end
      if #found > 0 then out:extend(found) elseif tag == 'hr' then out:insert(pandoc.HorizontalRule()) else lost_html(x) end
    end
    i = i + 1
  end
  return out
end

-- Raw TeX: a formula environment is a formula, everything else stays visible as code.
local MATH_ENV = {equation = 1, align = 1, gather = 1, multline = 1, eqnarray = 1, alignat = 1, flalign = 1, displaymath = 1, math = 1}
local function raw_other(x)
  if x.format == 'typst' and C.input.kind == 'docx' then return end  -- ours, from word.lua
  local env = x.format:match('tex') and x.text:match('^%s*\\begin{(%a+)%*?}')
  local block = x.t == 'RawBlock'
  if env and MATH_ENV[env] then
    local m = pandoc.Math('DisplayMath', x.text)
    return block and pandoc.Para{m} or m
  end
  if x.format:match('tex') and x.text:match('^%s*\\%a*newcommand') or x.text:match('^%s*\\def\\') then
    return {}  -- Pandoc has already applied it to the formulas
  end
  if block and x.text:match('^%s*\\%a*page%a*%s*$') or x.text:match('^%s*\\clearpage%s*$') then
    return block and rawblock('#pagebreak()') or raw('#pagebreak()')
  end
  issue('raw_code')
  return block and pandoc.CodeBlock(x.text) or pandoc.Code(x.text)
end

return {inlines = html_inlines, blocks = html_blocks, raw = raw_other}
