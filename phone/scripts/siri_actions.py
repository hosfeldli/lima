#!/usr/bin/env python3
"""Runs Lima's Siri actions from outside the app (SiriFlowTests, iOS 27 and later)
with a recipe put in the Simulator's Cookbook first, and takes it away after.

    python3 phone/scripts/siri_actions.py "<simulator name or id>" [path to .xctestrun]
"""
import glob
import json
import os
import pathlib
import subprocess
import sys
import time

# New each time: a run or a timer an earlier test left isn't this one's.
RECIPE_ID = f"lima-siri-{int(time.time())}"
RECIPE = {
    "id": RECIPE_ID, "title": "Siri Test Cookies", "chapter": "", "drawing": "", "note": "", "state": {},
    "savedAt": 1, "updatedAt": 1,
    "recipe": {
        "title": "Siri Test Cookies", "servings": 4, "source": {"url": "https://example.com/siri-test", "site": "example.com"},
        "ingredients": [
            {"text": "2 tbsp butter", "name": "butter", "quantity": 2, "unit": "tbsp", "kind": "volume"},
            {"text": "3 eggs", "name": "eggs", "quantity": 3, "unit": "", "kind": "count"},
        ],
        "steps": [{"text": "Mix 2 tbsp butter with the sugar."}, {"text": "Bake for 12 minutes."}, {"text": "Serve."}],
    },
}


def clear(sim, folder):
    """Takes this test's recipes away, with Lima closed so it can't write them again."""
    subprocess.run(["xcrun", "simctl", "terminate", sim, "dev.lima.phone"], capture_output=True)
    for file in folder.glob("lima-siri-*.json"):
        file.unlink()


def main():
    sim = sys.argv[1]
    products = os.environ.get("PHONE_DD", "build/phone") + "/Build/Products"
    testrun = sys.argv[2] if len(sys.argv) > 2 else max(glob.glob(f"{products}/*.xctestrun"), key=os.path.getmtime)
    app = next(pathlib.Path(testrun).parent.glob("Debug-iphonesimulator/Lima.app"))
    subprocess.run(["xcrun", "simctl", "bootstatus", sim, "-b"], check=True, stdout=subprocess.DEVNULL)
    subprocess.run(["xcrun", "simctl", "install", sim, str(app)], check=True)
    data = subprocess.run(["xcrun", "simctl", "get_app_container", sim, "dev.lima.phone", "data"],
                          check=True, capture_output=True, text=True).stdout.strip()
    recipe = pathlib.Path(data) / "Library/Application Support/Lima/Cookbook/recipes" / f"{RECIPE_ID}.json"
    recipe.parent.mkdir(parents=True, exist_ok=True)
    clear(sim, recipe.parent)
    recipe.write_text(json.dumps(RECIPE))
    where = f"platform=iOS Simulator,{'id' if sim.count('-') == 4 else 'name'}={sim}"
    environment = dict(os.environ, TEST_RUNNER_LIMA_SIRI_RECIPE=RECIPE_ID)
    if os.environ.get("LIMA_SHOTS"):
        environment["TEST_RUNNER_LIMA_SHOTS"] = os.environ["LIMA_SHOTS"]
    try:
        return subprocess.run(["xcodebuild", "test-without-building", "-xctestrun", testrun, "-destination", where,
                               "-only-testing:LimaPhoneUITests/SiriFlowTests" + os.environ.get("LIMA_SIRI_TEST", "")], env=environment).returncode
    finally:
        clear(sim, recipe.parent)


if __name__ == "__main__":
    sys.exit(main())
