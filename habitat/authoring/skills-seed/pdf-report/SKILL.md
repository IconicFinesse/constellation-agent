---
name: PDF Report
description: Create a simple one-page PDF report with the sandbox's Python (standard library only) and save it where the user can download it
---

Use this skill when the user wants a PDF report or summary.

Your sandbox has no PDF libraries and no network, and binary files
cannot travel back through the outputs channel — so generate a
minimal **ASCII-only PDF** (base-14 Helvetica, uncompressed stream)
with Python's standard library, print it to stdout, and save the
exact text with `file_write` to a `.pdf` path in the layer. The user
downloads it from the Files page.

Keep the report small: stdout is capped, so stay under roughly
5,000 characters of PDF — one page, a title and up to ~35 lines.
Split longer reports into several PDFs.

```python
import sys

def esc(s):
    return s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')

def make_pdf(title, lines):
    content = ["BT /F1 20 Tf 56 756 Td (%s) Tj ET" % esc(title)]
    y = 716
    for line in lines:
        content.append("BT /F1 11 Tf 56 %d Td (%s) Tj ET" % (y, esc(line)))
        y -= 16
    stream = "\n".join(content).encode('ascii')
    objs = []
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objs.append(("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                 "/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>").encode('ascii'))
    objs.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += ("%d 0 obj\n" % i).encode('ascii') + body + b"\nendobj\n"
    xref = len(out)
    out += ("xref\n0 %d\n" % (len(objs) + 1)).encode('ascii')
    out += b"0000000000 65535 f \n"
    for off in offsets:
        out += ("%010d 00000 n \n" % off).encode('ascii')
    out += ("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)).encode('ascii')
    return bytes(out)

pdf = make_pdf("TITLE HERE", ["Line one.", "Line two."])
sys.stdout.write(pdf.decode('ascii'))
```

Rules:

- ASCII only in title and lines (the escape helper handles `\`, `(`,
  `)`; replace any other non-ASCII character before generating).
- Save stdout **verbatim** — every byte matters, the cross-reference
  offsets are computed from exact positions. Do not let the text pass
  through anything that trims trailing spaces.
- Verify before delivering: the saved file starts with `%PDF-1.4` and
  ends with `%%EOF`.
