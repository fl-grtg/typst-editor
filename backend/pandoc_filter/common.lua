-- Shared by all parts of the filter: the order from input.json, the counted problems, small helpers.
local C = {issues = {}, used = {}, taken = {}}

local f = assert(io.open('input.json', 'rb'))
C.input = pandoc.json.decode(f:read('a'), false); f:close()

function C.issue(code, n) C.issues[code] = (C.issues[code] or 0) + (n or 1) end
function C.quoted(s) return '"' .. s:gsub('[\\"]', '\\%0'):gsub('[\r\n]+', ' ') .. '"' end
function C.typst(blocks)
  return (pandoc.write(pandoc.Pandoc(blocks), 'typst+smart', {wrap_text = 'none'}):gsub('%s+$', ''))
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
    for text in C.typst(blocks):gmatch('(.-)' .. mark .. '|') do out[#out + 1] = text:gsub('^\n+', ''):gsub('%s+$', '') end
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
  return blocks:walk(in_text and {RawBlock = fill, RawInline = fill} or {RawBlock = fill})
end
local in_text = false  -- a placeholder inside a paragraph, not only in blocks of ours
function C.raw(s)
  if s:find(mark, 1, true) then in_text = true end
  return pandoc.RawInline('typst', s)
end
function C.rawblock(s) return pandoc.RawBlock('typst', s .. '\n\n') end  -- with an empty line after it
function C.trim(list)
  while #list > 0 and (list[1].t == 'Space' or list[1].t == 'SoftBreak') do list:remove(1) end
  while #list > 0 and (list[#list].t == 'Space' or list[#list].t == 'SoftBreak') do list:remove(#list) end
  return list
end

return C
