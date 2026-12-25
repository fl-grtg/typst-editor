-- Shared by all parts of the filter: the order from input.json, the counted problems, small helpers.
local C = {issues = {}, used = {}, taken = {}}

local f = assert(io.open('input.json', 'rb'))
C.input = pandoc.json.decode(f:read('a'), false); f:close()

function C.issue(code, n) C.issues[code] = (C.issues[code] or 0) + (n or 1) end
function C.quoted(s) return '"' .. s:gsub('[\\"]', '\\%0'):gsub('[\r\n]+', ' ') .. '"' end
function C.typst(blocks)
  return (pandoc.write(pandoc.Pandoc(blocks), 'typst+smart', {wrap_text = 'none'}):gsub('%s+$', ''))
end
function C.inline(list) return C.typst{pandoc.Plain(list)} end
function C.raw(s) return pandoc.RawInline('typst', s) end
function C.rawblock(s) return pandoc.RawBlock('typst', s .. '\n\n') end  -- with an empty line after it
function C.trim(list)
  while #list > 0 and (list[1].t == 'Space' or list[1].t == 'SoftBreak') do list:remove(1) end
  while #list > 0 and (list[#list].t == 'Space' or list[#list].t == 'SoftBreak') do list:remove(#list) end
  return list
end

return C
