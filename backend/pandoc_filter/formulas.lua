-- TeX formulas as Typst.
local C = ...

-- Pandoc escapes every bracket that is part of the text of a formula: f\(x\,y\). Typst reads f(x,y) the same way
-- unless the bracket follows a name of several letters, a script or a fraction bar.
local function tidy(s)
  local out, stack, i = {}, {}, 1
  local close = {['('] = ')', ['['] = ']'}
  while i <= #s do
    local c = s:sub(i, i)
    if c == '"' then
      local j = i + 1
      while j <= #s and s:sub(j, j) ~= '"' do j = j + (s:sub(j, j) == '\\' and 2 or 1) end
      out[#out + 1] = s:sub(i, j); i = j + 1
    elseif c == '\\' then
      local n = s:sub(i + 1, i + 1); local top = stack[#stack]
      out[#out + 1] = '\\' .. n
      if close[n] then
        local prev = ''
        for k = #out - 1, math.max(1, #out - 12), -1 do prev = out[k] .. prev end
        local free = not prev:match('[_%^/]%s*[%w%.\128-\255]*$') and not prev:match('[%a\128-\255%.][%a\128-\255%.]$')
        stack[#stack + 1] = {want = close[n], at = #out, free = free, commas = {}}
      elseif top and top.want == n and top.at then
        if top.free then
          out[top.at] = out[top.at]:sub(2); out[#out] = n
          for _, k in ipairs(top.commas) do out[k] = ',' end
        end
        stack[#stack] = nil
      elseif (n == ')' or n == ']') then
        for _, f in ipairs(stack) do f.free = false end
        if top and top.at then stack[#stack] = nil end
      elseif n == ',' and top and top.at then top.commas[#top.commas + 1] = #out
      end
      i = i + 2
    else
      if c == '(' then stack[#stack + 1] = {want = ')'} end
      if c == ')' and #stack > 0 then
        -- an unclosed text bracket inside a call: leave it escaped
        while #stack > 0 and stack[#stack].at do stack[#stack] = nil end
        stack[#stack] = nil
      end
      out[#out + 1] = c; i = i + 1
    end
  end
  return table.concat(out)
end

local known = {}
local function learn(texts)
  local new = {}
  for _, text in ipairs(texts) do if known[text] == nil then known[text] = false; new[#new + 1] = text end end
  local lists = {}
  for k, text in ipairs(new) do lists[k] = {pandoc.Math('InlineMath', text)} end
  for k, s in ipairs(C.write_all(lists)) do
    local body = s:match('^%$(.*)%$$')
    known[new[k]] = body and tidy(body) or false
  end
end

-- The formula between its dollar signs, nil when Pandoc cannot read the TeX.
local function formula(text)
  if known[text] == nil then learn{text} end
  return known[text] or nil
end

return {formula = formula, learn = learn}
