"""Replay transport: serves previously RECORDED real responses. It is a replay of captured
traffic, not a stand-in that invents responses."""

from __future__ import annotations

import json
from pathlib import Path

import httpx

FIXTURES = Path(__file__).parent / "fixtures"


def recorded(name: str) -> dict:  # type: ignore[type-arg]
    data: dict = json.loads((FIXTURES / name).read_text())  # type: ignore[type-arg]
    return data


class ReplayTransport(httpx.AsyncBaseTransport):
    """Returns the queued recorded responses in order; the last one repeats if `repeat`."""

    def __init__(self, responses: list[tuple[int, dict[str, str], bytes]], repeat: bool = False):
        self._queue = list(responses)
        self._repeat = repeat
        self.calls: list[httpx.Request] = []

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if not self._queue:
            raise AssertionError("unexpected network call: replay queue is empty")
        status, headers, body = self._queue[0] if self._repeat else self._queue.pop(0)
        return httpx.Response(status, headers=headers, content=body, request=request)
