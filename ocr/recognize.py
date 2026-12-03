"""Regression Lab local captcha recognizer backed by ddddocr.

  python -I ocr/recognize.py --charset digits < captcha.png   prints {"text": "..."}
  python -I ocr/recognize.py --self-test                      prints {"ok": true, ...}

stdout carries a single JSON line. Diagnostics go to stderr and never include
the recognized text. Exit codes: 0 ok, 1 error, 3 ddddocr missing, 4 invalid image.
"""
import argparse
import contextlib
import io
import json
import sys

MAX_IMAGE_BYTES = 8 * 1024 * 1024
LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
CHARSETS = {
    'digits': '0123456789',
    'letters': LETTERS,
    'alnum': '0123456789' + LETTERS,
    'any': None,  # ddddocr's full default charset
    # Arithmetic questions: digits, operators and the trailing "= ?", including common misreads (x for the times
    # sign, the CJK character yi for minus); the platform parses the question and computes the answer itself.
    'arithmetic': '0123456789+-\u00d7xX*\u00f7/=?\uff1f\u4e00\u2014\uff0d\uff0b\uff1d:',
}


def fail(code, message):
    print(message, file=sys.stderr)
    sys.exit(code)


def load(charset):
    # ddddocr may print banners while loading; stdout is reserved for the JSON result.
    with contextlib.redirect_stdout(sys.stderr):
        try:
            import ddddocr
        except ImportError as error:
            fail(3, 'ddddocr-missing: ' + str(error))
        ocr = ddddocr.DdddOcr(show_ad=False)
        if CHARSETS[charset]:
            # Pass the characters themselves: integer presets return empty text in ddddocr 1.6.1.
            ocr.set_ranges(CHARSETS[charset])
    return ocr


def recognize(ocr, image):
    with contextlib.redirect_stdout(sys.stderr):
        # png_fix flattens transparent pixels onto white; opaque pixels are unchanged.
        text = ocr.classification(image, png_fix=True)
    return text.strip() if isinstance(text, str) else ''


def self_test():
    ocr = load('digits')
    from importlib.metadata import version
    from PIL import Image, ImageDraw, ImageFont
    canvas = Image.new('RGB', (160, 60), 'white')
    ImageDraw.Draw(canvas).text((14, 6), '2048', fill='black', font=ImageFont.load_default(size=40))
    buffer = io.BytesIO()
    canvas.save(buffer, format='PNG')
    if recognize(ocr, buffer.getvalue()) != '2048':
        fail(1, 'self-test did not read the rendered 4-digit sample')
    print(json.dumps({'ok': True, 'ddddocr': version('ddddocr'), 'onnxruntime': version('onnxruntime'),
                      'python': sys.version.split()[0]}))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--charset', choices=sorted(CHARSETS), default='any')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    image = sys.stdin.buffer.read(MAX_IMAGE_BYTES + 1)
    if not image or len(image) > MAX_IMAGE_BYTES:
        fail(4, 'captcha image must be between 1 byte and 8 MiB')
    print(json.dumps({'text': recognize(load(args.charset), image)}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:  # one line for the caller; never echo recognized text
        fail(1, type(error).__name__ + ': ' + str(error)[:300])
