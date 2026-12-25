-- Title, subtitle, author, date and abstract from the start of a document.
local C = ...
local utils = pandoc.utils
local str = utils.stringify
local issue, quoted, trim = C.issue, C.quoted, C.trim

local function meta_inlines(v)
  local t = utils.type(v)
  if t == 'Inlines' then return v end
  if t == 'Blocks' then return utils.blocks_to_inlines(v) end
  if t == 'string' then return pandoc.Inlines(v) end
  if t == 'table' then  -- {name: ...}, {given: ..., family: ...}, {type: main, text: ...}
    local out = pandoc.Inlines{}
    for _, key in ipairs{'name', 'literal', 'text', 'given', 'family'} do
      if v[key] and (key ~= 'family' or not v.name) then
        if #out > 0 then out:insert(pandoc.Space()) end
        out:extend(meta_inlines(v[key]))
        if key == 'name' or key == 'literal' or key == 'text' then break end
      end
    end
    local used = {name = 1, literal = 1, text = 1, given = 1, family = 1, type = 1}
    for key in pairs(v) do if not used[key] then issue('metadata') end end
    return out
  end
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
  local names, divs, authors = {}, pandoc.Blocks{}, {}
  for _, name in ipairs(FRONT) do
    local list = meta_list(meta[name])
    if name == 'abstract' and utils.type(meta.abstract) == 'Blocks' then list = {meta.abstract} end
    for k, x in ipairs(list) do
      if name == 'author' then authors[k] = quoted((str(x):gsub('%s+$', ''))) end
      names[#names + 1] = name == 'title' and k > 1 and 'subtitle' or name
      divs:insert(pandoc.Div(name ~= 'abstract' and pandoc.Plain(x) or utils.type(x) == 'Blocks' and x or pandoc.Para(x)))
    end
  end
  return names, divs, authors
end

return {read = front_matter, list = meta_list, parts = FRONT}
