"""Compatibility entry point.

Some packaging recipes (the PyInstaller command in the README, for example)
target ``ota_tool.py``.  Forward to ``main.main()`` so that there is exactly
one source of truth for the bootstrap logic.
"""

from main import main

if __name__ == "__main__":
    raise SystemExit(main())
