-- Images: checks them, writes those inside the document to images/, builds the image(...) call.
local C = ...
local input, issue, quoted, used, taken = C.input, C.issue, C.quoted, C.used, C.taken
local images = {}  -- media name -> path written

local function image_type(d)
  if d:sub(1, 8) == '\137PNG\r\n\26\n' then return 'png' end
  if d:sub(1, 3) == '\255\216\255' then return 'jpg' end
  if d:sub(1, 6) == 'GIF87a' or d:sub(1, 6) == 'GIF89a' then return 'gif' end
  if d:sub(1, 4) == 'RIFF' and d:sub(9, 12) == 'WEBP' then return 'webp' end
  if d:sub(1, 5) == '%PDF-' then return 'pdf' end
  if d:sub(1, 1000):find('<svg[%s>]') then return 'svg' end
end

local function store_image(name, data)
  if images[name] then return images[name] end
  if #data > input.image_max then return nil, 'image_too_large' end
  local ext = image_type(data)
  if not ext then return nil, 'image_format' end
  local stem = name:match('^data:') and 'image' or name:match('([^/\\]*)$'):gsub('%.[^.]*$', '')
  stem = stem:gsub('[^A-Za-z0-9_-]+', '-'):sub(1, 60)
  if stem == '' then stem = 'image' end
  local path, n = 'images/' .. stem .. '.' .. ext, 1
  while taken[path:lower()] do n = n + 1; path = 'images/' .. stem .. '-' .. n .. '.' .. ext end
  if #used >= input.images_max then return nil, 'too_many_images' end
  local f = assert(io.open(path, 'wb')); f:write(data); f:close()
  taken[path:lower()] = true; images[name] = path; used[#used + 1] = path
  return path
end

local function near(path)  -- as the document has to write it
  local start = input.folder .. '/'
  if input.folder == '' then return path end
  return path:sub(1, #start) == start and path:sub(#start + 1) or '/' .. path
end

-- Path in the uploaded ZIP that a Markdown image names, as Typst has to write it.
local function zip_image(src)
  local ref = src:gsub('[?#].*$', ''):gsub('%%(%x%x)', function(h) return string.char(tonumber(h, 16)) end):gsub('\\', '/')
  local parts = {}
  if ref:sub(1, 1) ~= '/' then for p in input.folder:gmatch('[^/]+') do parts[#parts + 1] = p end end
  for p in ref:gmatch('[^/]+') do
    if p == '..' then
      if #parts == 0 then return nil, 'image_missing' end
      parts[#parts] = nil
    elseif p ~= '.' then parts[#parts + 1] = p end
  end
  local path = table.concat(parts, '/')
  local ok = input.files[path]
  if ok == nil then return nil, 'image_missing' end
  if not ok then return nil, 'image_format' end
  return near(path)
end

local function image_path(src)
  if input.kind == 'latex' then return near(src) end  -- found and checked by backend/latex
  if src:match('^data:') then
    local ok, _, data = pcall(pandoc.mediabag.fetch, src)
    if ok and data then return store_image(src, data) end
    return nil, 'image_format'
  end
  if input.kind == 'docx' then
    local _, data = pandoc.mediabag.lookup(src)
    if data then return store_image(src, data) end
    return nil, src:match('^%a[%w+.-]*:') and 'image_remote' or 'image_missing'
  end
  if src:match('^%a[%w+.-]*:') or src:match('^//') then return nil, 'image_remote' end
  return zip_image(src)
end

local function width(attr)
  local w = attr.width
  if not w then return '' end
  local n, unit = w:match('^([%d.]+)%s*([%a%%]*)$'); n = tonumber(n)
  if not n or n <= 0 then return '' end
  local inch = ({['in'] = 1, cm = 1 / 2.54, mm = 1 / 25.4, pt = 1 / 72, px = 1 / 96, [''] = 1 / 96})[unit]
  local percent = unit == '%' and n or inch and n * inch / 6.3 * 100  -- text width of an A4 page in Typst
  return percent and string.format(', width: %.0f%%', math.max(1, math.min(100, percent))) or ''
end

-- image(...) without the leading #, or nil and the text to show instead
local function image_call(i)
  local path, problem = image_path(i.src)
  local alt = i.attributes['x-alt'] or ''
  if path then
    return 'image(' .. C.piece(quoted(path) .. width(i.attributes) .. (alt ~= '' and ', alt: ' .. quoted(alt) or ''), 'image', path) .. ')'
  end
  issue(problem)
  local name = i.src:match('^data:') and 'data' or i.src:match('([^/\\]*)$')
  local text = pandoc.Str('[Image: ' .. (alt ~= '' and alt or name) .. ']')
  if problem == 'image_remote' and i.src:match('^https?:') then return nil, pandoc.Link({text}, i.src) end
  return nil, text
end

return image_call
