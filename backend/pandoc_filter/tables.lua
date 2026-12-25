-- Tables and figures.
local C = ...
local str = pandoc.utils.stringify
local issue, raw, rawblock, inline, image_call = C.issue, C.raw, C.rawblock, C.inline, C.image_call
local prepare, indent, content, wanted, by_id = C.prepare, C.indent, C.content, C.wanted, C.by_id
local shapes = C.shapes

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

local function table_call(t, normal)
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
  if normal then for _, r in ipairs(head) do out[#out + 1] = r end
  elseif #head == 1 then out[#out + 1] = '  table.header(' .. head[1]:sub(3, -2) .. '),'
  elseif #head > 1 then out[#out + 1] = '  table.header(\n  ' .. indent(table.concat(head, '\n')) .. '\n  ),' end
  for _, b in ipairs(t.bodies) do rows(b.head, out); rows(b.body, out) end
  rows(t.foot.rows, out)
  out[#out + 1] = ')'
  return table.concat(out, '\n')
end

local count = {tbl = 0, fig = 0}
local function counted(kind, typed)  -- before anything inside, which Typst counts later
  count[kind] = count[kind] + 1
  if typed and typed ~= tostring(count[kind]) then issue('renumbered') end
end
local function figure(call, caption, id)
  local label = ''
  if id and wanted[id] then label = ' <' .. by_id[id] .. '>' end
  local cap = #caption > 0 and '  caption: ' .. indent(content(caption)) .. ',\n' or ''
  return rawblock('#figure(\n  ' .. indent(call) .. ',\n' .. cap .. ')' .. label)
end

-- Typst cuts off a figure and a table header at the end of the page, and one with a footnote can keep it busy until
-- the memory is full. So we estimate the lines, rather too many: a page has about 45. A header is also repeated on
-- the next page, with every label in it, and a label must be unique.
local LONG = 20
local PAGE = 32  -- a figure of up to so many lines moves to the next page as a whole; table rows are taller than lines
local function lines(blocks, width)
  local n, once = 0, false  -- once: must not be repeated
  local function text(b) n = n + 1 + #str(b) // width end
  local function more(by) return function() n = n + by end end
  local function single() n = n + 2; once = true end
  pandoc.Div(blocks):walk{Para = text, Plain = text, DefinitionList = text, LineBlock = text, LineBreak = more(1),
    CodeBlock = function(c) n = n + 1 + select(2, c.text:gsub('\n', '')) end, Math = more(2), Image = more(LONG), Table = single, Figure = single,
    Header = function(h) text(h); single() end, Note = single,
    RawInline = function(x) if x.text:match(' <[^<> ]+>$') then once = true end end}
  return n, once
end
local function row_lines(list, columns, limit)
  local all, any = 0, false
  for _, r in ipairs(list) do
    local most = 0
    for _, c in ipairs(r.cells) do
      local n, once = lines(c.contents, math.max(80 * c.col_span // columns, 4))
      most = math.max(most, n); any = any or once
    end
    all = all + most
    if all > limit then break end
  end
  return all, any
end

function shapes.Table(t)
  local plain = #t.caption.long == 0 and not wanted[t.identifier]
  local columns, id = math.max(#t.colspecs, 1), t.identifier
  local head, once = row_lines(t.head.rows, columns, LONG)
  if not plain then
    counted('tbl', t.attributes['x-typed'])
    local all = head + lines(t.caption.long, 80) + row_lines(t.foot.rows, columns, PAGE)
    for _, b in ipairs(t.bodies) do if not C.long_table then all = all + row_lines(b.body, columns, PAGE) end end
    C.long_table = C.long_table or all > PAGE
  end
  local call = table_call(prepare(t), once or head > LONG)
  return plain and rawblock('#' .. call) or figure(call, prepare(pandoc.Div(t.caption.long)).content, id), false
end

local function image_box(i)
  local call, text = image_call(i)
  return call and raw('#box(' .. call .. ')') or text
end
C.image, shapes.Image = image_box, image_box

local function lone_image(p)
  if #p.content == 1 and p.content[1].t == 'Image' then
    local call, text = image_call(p.content[1])
    p.content = {call and raw('#' .. call) or text}
    return p, false
  end
end
shapes.Para, shapes.Plain = lone_image, lone_image

function shapes.Figure(f)
  local pictures, other = {}, false
  for _, b in ipairs(f.content) do
    if b.t == 'Plain' or b.t == 'Para' then
      for _, i in ipairs(b.content) do
        if i.t == 'Image' then pictures[#pictures + 1] = i elseif i.t ~= 'Space' and i.t ~= 'SoftBreak' then other = true end
      end
    else other = true end
  end
  counted('fig', f.attributes['x-typed'])
  C.long_figure = C.long_figure or (#pictures ~= 1 or other) and lines(f.content, 80) + lines(f.caption.long, 80) > PAGE
  local body
  if #pictures == 1 and not other then
    local call, text = image_call(pictures[1])
    body = call or '[' .. inline{text} .. ']'
  else body = content(prepare(pandoc.Div(f.content)).content) end
  return figure(body, prepare(pandoc.Div(f.caption.long)).content, f.identifier), false
end
