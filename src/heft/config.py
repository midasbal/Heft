"""Runtime configuration. The API key is read from the environment and never stored."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BASE_URL = "https://pro-api.coinmarketcap.com"
KEY_ENV = "CMC_API_KEY"
KEYLESS_PREFIX = "/public-api"
DATA_DIR_ENV = "HEFT_DATA_DIR"

# Index history starts here (CMC100 base date, value 100.00).
HISTORY_START = "2024-01-01"

# ~600 requests per minute on the Startup plan; stay a little under.
MIN_REQUEST_INTERVAL_S = 0.11


class MissingKeyError(RuntimeError):
    """Raised when CMC_API_KEY is absent. The message never contains key material."""


@dataclass(frozen=True)
class Paths:
    root: Path

    @property
    def db(self) -> Path:
        return self.root / "heft.sqlite"

    @property
    def archive(self) -> Path:
        return self.root / "archive"


def data_paths() -> Paths:
    root = Path(os.environ.get(DATA_DIR_ENV, "data")).resolve()
    return Paths(root)


def api_key() -> str:
    key = os.environ.get(KEY_ENV, "").strip()
    if not key:
        raise MissingKeyError(f"environment variable {KEY_ENV} is not set")
    return key
