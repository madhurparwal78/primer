"""Writes test/fixtures/resume.{pdf,docx,txt}: the same small resume in each format (stdlib only)."""
import zipfile, pathlib
LINES = ["Sam Rivera", "Backend Developer", "sam@example.com | Lisbon", "", "Summary",
         "Backend developer with 4 years of experience building APIs in Go and PostgreSQL.", "", "Experience",
         "Backend Developer at Parcelly, 2022 - Present",
         "- Built REST APIs in Go for parcel booking used by 300 merchants",
         "- Designed PostgreSQL schemas and indexes that cut a report query from 9s to 400ms", "", "Education",
         "University of Porto, BSc Computer Science, 2016 - 2020", "", "Skills: Go, PostgreSQL, Docker, Python"]
out = pathlib.Path(__file__).resolve().parent.parent / "test" / "fixtures"
(out / "resume.txt").write_text("\n".join(LINES) + "\n")

def esc(s): return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
content = "BT /F1 11 Tf 50 780 Td 14 TL " + " ".join(f"({esc(l)}) Tj T*" for l in LINES) + " ET"
objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
pdf, offs = b"%PDF-1.4\n", []
for i, o in enumerate(objs, 1):
    offs.append(len(pdf)); pdf += f"{i} 0 obj\n{o}\nendobj\n".encode("latin1")
x = len(pdf)
pdf += f"xref\n0 {len(objs)+1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offs)
pdf += f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{x}\n%%EOF\n".encode()
(out / "resume.pdf").write_bytes(pdf)

from xml.sax.saxutils import escape
body = "".join(f"<w:p><w:r><w:t xml:space=\"preserve\">{escape(l)}</w:t></w:r></w:p>" for l in LINES)
with zipfile.ZipFile(out / "resume.docx", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr("word/document.xml", f'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}</w:body></w:document>')
print("wrote", [p.name for p in out.glob("resume.*")])
