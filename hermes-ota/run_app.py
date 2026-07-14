"""PyInstaller entry point — imports ota.launcher as a real package submodule
so its relative imports (`from .config import ...`) resolve correctly. Running
ota/launcher.py directly as a script breaks that (no parent package).
"""
from ota.launcher import main

if __name__ == "__main__":
    raise SystemExit(main())
