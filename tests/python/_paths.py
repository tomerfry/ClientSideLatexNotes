"""Put the engine package on sys.path for the native test run."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "python"
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))
