#!/usr/bin/env python3
"""Zen's Essentials are named the Shelf in its English strings (rebrand_omni.shelf_text).

  python3 -m unittest browser/scripts/test_shelf_strings.py
"""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rebrand_omni import shelf_text  # noqa: E402


class ShelfStrings(unittest.TestCase):
    def test_menu_and_settings_strings_say_shelf(self):
        source = (
            "tab-context-zen-add-essential =\n    .label = Add to Essentials\n"
            "tab-context-zen-remove-essential =\n    .label = Remove from Essentials\n"
            "zen-settings-window-tabs-ctrl-tab-ignore-essentials = Skip Essentials\n"
            "zen-settings-window-pinned-separate-essentials = Keep separate Essentials for each container\n"
            "        { $isEssential ->\n            [true] Reset Essential Tab\n            *[false] Reset Pinned Tab\n        }\n"
        )
        out = shelf_text(source)
        self.assertIn(".label = Add to Shelf", out)
        self.assertIn(".label = Remove from Shelf", out)
        self.assertIn("= Skip the Shelf", out)
        self.assertIn("Keep a separate Shelf for each container", out)
        self.assertIn("[true] Reset Shelf Tile", out)
        self.assertNotIn("Essentials", out.replace("$isEssential", ""))

    def test_message_ids_and_variables_are_untouched(self):
        source = "zen-action-add-to-essentials = Add to Essentials\n{ $isEssential ->\n"
        out = shelf_text(source)
        self.assertTrue(out.startswith("zen-action-add-to-essentials = Add to Shelf"))
        self.assertIn("$isEssential", out)


if __name__ == "__main__":
    unittest.main()
