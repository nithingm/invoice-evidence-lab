"""Build a standalone viewer with images rendered from the actual source PDFs."""
import base64
import json
from pathlib import Path
import pymupdf as pdf

ROOT = Path(__file__).parent


def build(result):
    for row in result['cases']:
        with pdf.open(ROOT/'packets'/(row['id']+'.pdf')) as doc:
            for page, extracted in zip(doc, row['pages']):
                pix = page.get_pixmap(matrix=pdf.Matrix(1.65,1.65))
                extracted['png'] = base64.b64encode(pix.tobytes('png')).decode()
    template = (ROOT/'viewer.html').read_text(encoding='utf-8')
    serialized = json.dumps(result, separators=(',',':')).replace('<', r'\u003c')
    (ROOT/'docs').mkdir(exist_ok=True)
    (ROOT/'docs/index.html').write_text(template.replace('/*RESULTS*/null', serialized), encoding='utf-8')
