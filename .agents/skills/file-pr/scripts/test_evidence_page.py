#!/usr/bin/env python3
"""Unit tests for HTML caption escaping in evidence-page.py."""

import html
import importlib.util
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

SCRIPT_PATH = Path(__file__).with_name("evidence-page.py")


def load_evidence_page_module():
    spec = importlib.util.spec_from_file_location("evidence_page", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


evidence_page = load_evidence_page_module()


class EvidencePageEscapingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmpdir.name)
        self.img_path = self.tmp_path / "sample.png"
        Image.new("RGB", (1, 1), color=(255, 0, 0)).save(self.img_path, "PNG")
        self.img_path_2 = self.tmp_path / "sample2.png"
        Image.new("RGB", (1, 1), color=(0, 255, 0)).save(self.img_path_2, "PNG")
        self.video_path = self.tmp_path / "clip.mp4"
        self.video_path.write_bytes(b"fake-mp4-bytes")

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_media_escapes_html_metacharacters_in_img_alt(self) -> None:
        caption = '<b>verso-marker" data-x="1</b> & \'single\''
        expected = html.escape(caption, quote=True)

        rendered = evidence_page.media(self.img_path, caption)

        self.assertIn(f'<img alt="{expected}" src="data:image/jpeg;base64,', rendered)
        self.assertNotIn("<b>", rendered)
        self.assertNotIn('data-x="1', rendered)

    def test_figure_escapes_caption_in_figcaption_and_img_alt_without_double_escaping(self) -> None:
        caption = '<b>verso-marker" data-x="1</b> & \'single\''
        expected = html.escape(caption, quote=True)

        rendered = evidence_page.figure(caption, [self.img_path])

        self.assertIn(f"<figcaption>{expected}</figcaption>", rendered)
        self.assertIn(f'<img alt="{expected}" src="data:image/jpeg;base64,', rendered)
        self.assertNotIn("<b>", rendered)
        self.assertNotIn('data-x="1', rendered)
        self.assertNotIn("&amp;lt;", rendered)
        self.assertNotIn("&amp;quot;", rendered)
        self.assertNotIn("&amp;amp;", rendered)

    def test_figure_multiple_images_row_escapes_without_double_escaping(self) -> None:
        caption = '<img src=x onerror="alert(1)"> & "quotes"'
        expected = html.escape(caption, quote=True)

        rendered = evidence_page.figure(caption, [self.img_path, self.img_path_2])

        self.assertIn(f"<figcaption>{expected}</figcaption>", rendered)
        self.assertIn('<div class="row">', rendered)
        self.assertEqual(rendered.count(f'<img alt="{expected}" '), 2)
        self.assertNotIn("&amp;lt;", rendered)

    def test_figure_video_escapes_figcaption(self) -> None:
        caption = '<script>alert("xss")</script> & \'test\''
        expected = html.escape(caption, quote=True)

        rendered = evidence_page.figure(caption, [self.video_path])

        self.assertIn(f"<figcaption>{expected}</figcaption>", rendered)
        self.assertIn('<video controls muted loop playsinline src="data:video/mp4;base64,', rendered)
        self.assertNotIn("<script>", rendered)

    def test_plain_caption_unchanged(self) -> None:
        caption = "Before and after layout"

        rendered = evidence_page.figure(caption, [self.img_path])

        self.assertIn(f"<figcaption>{caption}</figcaption>", rendered)
        self.assertIn(f'<img alt="{caption}" src="data:image/jpeg;base64,', rendered)

    def test_cli_escapes_caption_end_to_end(self) -> None:
        caption = '<b>verso-marker" data-x="1</b>'
        expected = html.escape(caption, quote=True)
        out_html = self.tmp_path / "out.html"

        result = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), str(out_html), f"{caption}={self.img_path}"],
            check=True,
            capture_output=True,
            text=True,
        )

        self.assertIn(str(out_html), result.stdout)
        output = out_html.read_text()
        self.assertIn(f"<figcaption>{expected}</figcaption>", output)
        self.assertIn(f'<img alt="{expected}" src="data:image/jpeg;base64,', output)
        self.assertNotIn("<b>verso-marker", output)
        self.assertNotIn('data-x="1', output)


if __name__ == "__main__":
    unittest.main()
