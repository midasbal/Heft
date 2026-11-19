"""Pydantic models for the API boundary only. Everything downstream uses plain rows."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class _Loose(BaseModel):
    model_config = ConfigDict(extra="ignore")


class IndexConstituentModel(_Loose):
    id: int
    # Some CMC100 rows carry only `id` and `weight` (no name, symbol or url): optional.
    name: str | None = None
    symbol: str | None = None
    weight: float
    units: float | None = None
    priceUsd: float | None = None  # noqa: N815 - API field name


class IndexRowModel(_Loose):
    value: float
    update_time: str
    constituents: list[IndexConstituentModel]


class IndexHistoryModel(_Loose):
    data: list[IndexRowModel]


class QuoteUSDModel(_Loose):
    price: float | None = None
    market_cap: float | None = None
    circulating_supply: float | None = None
    total_supply: float | None = None


class QuotePointModel(_Loose):
    timestamp: str
    quote: dict[str, QuoteUSDModel]


class QuoteAssetModel(_Loose):
    id: int
    name: str
    symbol: str
    quotes: list[QuotePointModel]
