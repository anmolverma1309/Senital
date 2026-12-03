"""Fail-closed network configuration for the local verification backend."""

from __future__ import annotations

from dataclasses import dataclass
from ipaddress import ip_address
import os
from urllib.parse import urlsplit


DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8010
DEFAULT_LOCAL_ORIGINS = frozenset(
    {
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
    }
)


class BackendConfigurationError(ValueError):
    """Raised when an unsafe or unsupported backend network configuration is requested."""


@dataclass(frozen=True)
class BackendServerConfig:
    host: str
    port: int
    allowed_origins: frozenset[str]


def _is_loopback_host(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return False


def _parse_local_origin(value: str) -> str:
    parsed = urlsplit(value)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path
        or parsed.query
        or parsed.fragment
        or not parsed.hostname
        or not _is_loopback_host(parsed.hostname)
    ):
        raise BackendConfigurationError(
            "GRID_BACKEND_ALLOWED_ORIGINS must contain exact HTTP(S) loopback origins without paths."
        )
    try:
        parsed.port
    except ValueError as error:
        raise BackendConfigurationError(
            "GRID_BACKEND_ALLOWED_ORIGINS contains an invalid port."
        ) from error
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def load_backend_config(environ: dict[str, str] | None = None) -> BackendServerConfig:
    values = os.environ if environ is None else environ
    host = values.get("GRID_BACKEND_HOST", DEFAULT_HOST).strip() or DEFAULT_HOST
    if host.lower() not in {"127.0.0.1", "localhost"}:
        raise BackendConfigurationError(
            "The verification backend is local-only and permits only 127.0.0.1 or localhost binding."
        )

    raw_origins = values.get("GRID_BACKEND_ALLOWED_ORIGINS")
    if raw_origins is None:
        allowed_origins = DEFAULT_LOCAL_ORIGINS
    else:
        entries = [entry.strip() for entry in raw_origins.split(",") if entry.strip()]
        if not entries:
            raise BackendConfigurationError(
                "GRID_BACKEND_ALLOWED_ORIGINS must contain at least one exact loopback origin."
            )
        allowed_origins = frozenset(_parse_local_origin(entry) for entry in entries)

    return BackendServerConfig(host, DEFAULT_PORT, allowed_origins)
