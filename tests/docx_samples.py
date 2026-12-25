"""Small Word files built from XML, so that the tests need neither Word nor binary samples."""
import io
import struct
import zipfile
import zlib
from collections.abc import Mapping, Sequence

NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" '
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" '
      'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" '
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"')
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml"


def png(width: int = 60, height: int = 40) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = b"".join(b"\0" + b"\x30\x60\x90" * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def t(text: str, props: str = "") -> str:
    text = text.replace("&", "&amp;").replace("<", "&lt;")
    return f'<w:r>{f"<w:rPr>{props}</w:rPr>" if props else ""}<w:t xml:space="preserve">{text}</w:t></w:r>'


def p(*runs: str, style: str = "", num: tuple[int, int] | None = None) -> str:
    props = (f'<w:pStyle w:val="{style}"/>' if style else "") + (
        f'<w:numPr><w:ilvl w:val="{num[1]}"/><w:numId w:val="{num[0]}"/></w:numPr>' if num else "")
    return f"<w:p>{f'<w:pPr>{props}</w:pPr>' if props else ''}{''.join(r if r.startswith('<') else t(r) for r in runs)}</w:p>"


def field(code: str, text: str) -> str:
    code = code.replace("&", "&amp;").replace("<", "&lt;")
    return (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {code} </w:instrText></w:r>'
            f'<w:r><w:fldChar w:fldCharType="separate"/></w:r>{t(text)}<w:r><w:fldChar w:fldCharType="end"/></w:r>')


def bookmark(name: str, inner: str, number: int = 1) -> str:
    return f'<w:bookmarkStart w:id="{number}" w:name="{name}"/>{inner}<w:bookmarkEnd w:id="{number}"/>'


def picture(rel: str, inches: float = 3.15) -> str:
    size = int(inches * 914400)
    return (f'<w:r><w:drawing><wp:inline><wp:extent cx="{size}" cy="{size // 2}"/><wp:docPr id="1" name="Picture 1"/><a:graphic>'
            f'<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="x"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{rel}"/></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="{size}" cy="{size // 2}"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>')


def table(rows: list[list[str]], header: bool = True) -> str:
    def row(i: int, cells: list[str]) -> str:
        head = "<w:trPr><w:tblHeader/></w:trPr>" if header and i == 0 else ""
        return f"<w:tr>{head}{''.join(c if c.startswith('<w:tc>') else f'<w:tc>{c if c.startswith("<w:p>") else p(c)}</w:tc>' for c in cells)}</w:tr>"
    look = f'<w:tblLook w:firstRow="{int(header)}"/>'
    return f"<w:tbl><w:tblPr>{look}</w:tblPr><w:tblGrid>{'<w:gridCol w:w=\"2000\"/>' * len(rows[0])}</w:tblGrid>{''.join(row(i, r) for i, r in enumerate(rows))}</w:tbl>"


def math(inner: str, block: bool = False) -> str:
    return f"<m:oMathPara><m:oMath>{inner}</m:oMath></m:oMathPara>" if block else f"<m:oMath>{inner}</m:oMath>"


def mr(text: str) -> str:
    return f"<m:r><m:t>{text}</m:t></m:r>"


STYLES = "".join(f'<w:style w:type="paragraph" w:styleId="{i}"><w:name w:val="{n}"/></w:style>' for i, n in
                 [("Title", "Title"), ("Subtitle", "Subtitle"), ("Author", "Author"), ("Heading1", "heading 1"), ("Heading2", "heading 2"),
                  ("Caption", "caption"), ("Quote", "Quote"), ("TOC1", "toc 1"), ("TOCHeading", "TOC Heading")])


def docx(body: str, *, media: Mapping[str, bytes] | None = None, extra: Mapping[str, str | bytes] | None = None, footnotes: str = "",
         external: Mapping[str, str] | None = None, lang: str = "", missing: Sequence[str] = ()) -> bytes:
    """`media`: name -> bytes, related as the name without its suffix. `external`: relation id -> address."""
    rels = {"st": f'Type="{REL}/styles" Target="styles.xml"', "nu": f'Type="{REL}/numbering" Target="numbering.xml"'}
    parts: dict[str, str | bytes] = {}
    for name, data in (media or {}).items():
        rels[name.rsplit(".", 1)[0]] = f'Type="{REL}/image" Target="media/{name}"'
        parts[f"word/media/{name}"] = data
    for rid, url in (external or {}).items():
        kind = "hyperlink" if rid.startswith("link") else "image"
        rels[rid] = f'Type="{REL}/{kind}" Target="{url}" TargetMode="External"'
    rels |= {rid: f'Type="{REL}/image" Target="media/{rid}.png"' for rid in missing}
    if footnotes:
        rels["fn"] = f'Type="{REL}/footnotes" Target="footnotes.xml"'
        parts["word/footnotes.xml"] = f'<w:footnotes {NS}><w:footnote w:id="1"><w:p>{t(footnotes)}</w:p></w:footnote></w:footnotes>'
    level = "".join(f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="{f}"/><w:lvlText w:val="%{i + 1}."/></w:lvl>'
                    for i, f in enumerate(["decimal", "lowerLetter"]))
    parts |= {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>'
                               '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                               f'<Override PartName="/word/document.xml" ContentType="{MAIN}.document.main+xml"/></Types>',
        "_rels/.rels": f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="d" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                        + "".join(f'<Relationship Id="{k}" {v}/>' for k, v in rels.items()) + "</Relationships>",
        "word/styles.xml": f'<w:styles {NS}><w:docDefaults><w:rPrDefault><w:rPr>{f"<w:lang w:val=\"{lang}\"/>" if lang else ""}</w:rPr></w:rPrDefault></w:docDefaults>{STYLES}</w:styles>',
        "word/numbering.xml": f'<w:numbering {NS}><w:abstractNum w:abstractNumId="0">{level}</w:abstractNum>'
                              '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>'
                              '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
        "word/document.xml": f"<w:document {NS}><w:body>{body}</w:body></w:document>",
    }
    parts |= extra or {}
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, part in parts.items():
            z.writestr(name, part)
    return out.getvalue()
