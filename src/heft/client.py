"""Rate-limited async CoinMarketCap client that archives every response.

The API key is read once from the environment, sent only as a request header, and never
logged, printed, stored in the archive, or included in an exception message.
"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass
from typing import Any

import httpx
from tenacity import (
    AsyncRetrying,
    RetryCallState,
    retry_if_exception_type,
    stop_after_attempt,
    wait_random_exponential,
)

from heft.archive import Archive, ArchiveRecord
from heft.config import BASE_URL, KEYLESS_PREFIX, MIN_REQUEST_INTERVAL_S, api_key


class RetryableHTTPError(Exception):
    """A 429 or 5xx response; the response has already been archived."""

    def __init__(self, status: int, retry_after: float | None) -> None:
        super().__init__(f"retryable HTTP status {status}")
        self.status = status
        self.retry_after = retry_after


class CMCError(Exception):
    """A non-retryable API failure (plan gate, bad parameter, ...)."""

    def __init__(self, endpoint: str, http_status: int, code: str | None, message: str) -> None:
        super().__init__(f"{endpoint}: HTTP {http_status}, error_code={code}: {message}")
        self.endpoint = endpoint
        self.http_status = http_status
        self.code = code


@dataclass(frozen=True)
class Fetched:
    record_id: int
    cached: bool  # True when served from the archive without a request
    payload: dict[str, Any]


class RateLimiter:
    """Spaces requests at least `interval` seconds apart (shared by all coroutines)."""

    def __init__(self, interval: float) -> None:
        self._interval = interval
        self._lock = asyncio.Lock()
        self._next = 0.0

    async def wait(self) -> None:
        async with self._lock:
            now = time.monotonic()
            delay = self._next - now
            if delay > 0:
                await asyncio.sleep(delay)
                now = time.monotonic()
            self._next = now + self._interval


def _retry_after(response: httpx.Response) -> float | None:
    raw = response.headers.get("retry-after")
    if raw is None:
        return None
    try:
        return max(0.0, float(raw))
    except ValueError:
        return None


def _wait_strategy(state: RetryCallState) -> float:
    jittered = wait_random_exponential(multiplier=1.0, max=60.0)(state)
    exc = state.outcome.exception() if state.outcome else None
    if isinstance(exc, RetryableHTTPError) and exc.retry_after is not None:
        return max(jittered, exc.retry_after)
    return jittered


class CMCClient:
    def __init__(
        self,
        archive: Archive,
        *,
        key: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
        base_url: str = BASE_URL,
        max_attempts: int = 8,
        min_interval: float = MIN_REQUEST_INTERVAL_S,
        wait: Any = None,
        keyless: bool = False,
    ) -> None:
        """`keyless=True` talks to the public routes: no key is read or sent, and every request
        goes through the `/public-api` prefix. The archived endpoint name stays the logical one."""
        self._archive = archive
        self._keyless = keyless
        self._key = "" if keyless else (key if key is not None else api_key())
        self._http = httpx.AsyncClient(
            base_url=base_url,
            transport=transport,
            timeout=httpx.Timeout(120.0, connect=15.0),
            headers={"Accept": "application/json"},
        )
        self._limiter = RateLimiter(min_interval)
        self._max_attempts = max_attempts
        self._wait = wait if wait is not None else _wait_strategy
        self.requests_made = 0
        self.retries = 0

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> CMCClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    # ---- internals -----------------------------------------------------------------------

    def _redact(self, text: str) -> str:
        return text.replace(self._key, "***") if self._key else text

    async def _once(self, endpoint: str, params: dict[str, Any]) -> ArchiveRecord:
        await self._limiter.wait()
        self.requests_made += 1
        try:
            response = await self._http.get(
                f"{KEYLESS_PREFIX}{endpoint}" if self._keyless else endpoint,
                params=params,
                headers=None if self._keyless else {"X-CMC_PRO_API_KEY": self._key},
            )
        except httpx.TransportError:
            # Status 0 marks a transport failure; the exception text is deliberately dropped.
            raise RetryableHTTPError(0, None) from None
        record = self._archive.put(endpoint, params, response.status_code, response.content)
        if response.status_code == 429 or response.status_code >= 500:
            raise RetryableHTTPError(response.status_code, _retry_after(response))
        return record

    async def _fetch(self, endpoint: str, params: dict[str, Any]) -> ArchiveRecord:
        attempt = 0
        record: ArchiveRecord | None = None
        async for state in AsyncRetrying(
            retry=retry_if_exception_type(RetryableHTTPError),
            stop=stop_after_attempt(self._max_attempts),
            wait=self._wait,
            reraise=True,
        ):
            with state:
                attempt += 1
                if attempt > 1:
                    self.retries += 1
                record = await self._once(endpoint, params)
        assert record is not None
        return record

    # ---- public --------------------------------------------------------------------------

    async def get(self, endpoint: str, params: dict[str, Any], *, refetch: bool = False) -> Fetched:
        """GET an endpoint. Served from the archive when a successful response is already held."""
        if not refetch:
            existing = self._archive.find_ok(endpoint, params)
            if existing is not None:
                body = self._archive.read_body(existing)
                return Fetched(existing, True, json.loads(body))
        record = await self._fetch(endpoint, params)
        body = self._archive.read_body(record.id)
        try:
            payload = json.loads(body)
        except ValueError:
            raise CMCError(endpoint, record.http_status, None, "non-JSON response body") from None
        if record.http_status != 200 or record.api_error_code not in ("0",):
            status = payload.get("status", {}) if isinstance(payload, dict) else {}
            message = self._redact(str(status.get("error_message", "")))
            raise CMCError(endpoint, record.http_status, record.api_error_code, message)
        return Fetched(record.id, False, payload)
