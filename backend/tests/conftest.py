import textwrap

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import create_app


def make_minimal_pdf_bytes(text: str) -> bytes:
    """Build a valid single-page PDF 1.4 readable cleanly by pdfplumber and pypdf."""
    lines: list[str] = []
    for raw_line in text.splitlines():
        if not raw_line.strip():
            lines.append(" ")
            continue
        lines.extend(textwrap.wrap(raw_line, width=92) or [" "])

    content_ops = ["BT", "/F1 10 Tf", "50 760 Td", "14 TL"]
    for idx, line in enumerate(lines[:48]):
        ascii_line = line.encode("ascii", errors="replace").decode("ascii")
        escaped = ascii_line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        if idx == 0:
            content_ops.append(f"({escaped}) Tj")
        else:
            content_ops.append(f"T* ({escaped}) Tj")
    content_ops.append("ET")
    stream_bytes = "\n".join(content_ops).encode("latin-1")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream\nendobj\n"
        ),
    ]

    pdf_parts = [b"%PDF-1.4\n"]
    offsets = [0]
    cursor = len(pdf_parts[0])
    for obj in objects:
        offsets.append(cursor)
        pdf_parts.append(obj)
        cursor += len(obj)

    xref_pos = cursor
    xref_lines = [f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii")]
    for off in offsets[1:]:
        xref_lines.append(f"{off:010d} 00000 n \n".encode("ascii"))
    trailer = (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_pos}\n%%EOF\n"
    ).encode("ascii")

    return b"".join(pdf_parts + xref_lines + [trailer])


@pytest.fixture
async def client() -> AsyncClient:
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
