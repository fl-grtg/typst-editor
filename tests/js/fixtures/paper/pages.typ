#set page(width:12cm,height:10cm,margin:(top:2.2cm,bottom:2cm),header:[Left head #h(1fr) Right head #line(length:100%)],footer:[Foot left #h(1fr) #context counter(page).display()])
#page(header:none,footer:none,margin:.5cm)[Cover title at the very top #v(1fr) Cover bottom line]
= First
Body one#footnote[Note one that is long enough to wrap over the line of this very small page here.] and two#footnote[Note two.] text. #lorem(150)
#place(top+left,dy:-1cm)[placed high]
#footnote[A third note.] #lorem(90)
#set page(columns:2)
Column text#footnote[Column note.] #lorem(120)
#set page(columns:1,background:rotate(30deg,text(50pt,fill:luma(220))[SECRET]),margin:(left:4cm,right:1cm))
#place(left,dx:-3cm)[side remark] Last part#footnote[Final note.] ends here.
$ mat(1,2;3,4) vec(a,b) = cases(x "if" y, z "else") $
