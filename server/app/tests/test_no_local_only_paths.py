"""Keep backend tests runnable from a clean checkout."""

import re
from pathlib import Path


def test_no_local_only_paths() -> None:
    # Match private path components in both string paths and pathlib expressions.
    local_path = re.compile(r"""\.orchestra(?=[/\\'"])|[/]Users/""")
    violations = []
    for path in sorted(Path(__file__).parent.glob("*.py")):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if local_path.search(line):
                violations.append(f"{path.name}:{number}")
    assert not violations, "Local-only paths in backend tests:\n" + "\n".join(violations)
