"""Settings: environment variables plus the model route file (config/models.yaml).

Everything is read and validated once at startup. A missing required value stops
the server with a log line naming the item (7-1 설정 오류).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from chat_ai.prompt.assembler import PROMPT_KEYS, TemplateError, load_prompt

ROOT_DIR = Path(__file__).resolve().parents[2]
ROUTE_NAMES = ("chat_general", "chat_adult", "compact")
# Request fields the route's own keys or the code already set. A route's `params` may not repeat
# them: the call would fail on every request, or silently override the route.
RESERVED_PARAMS = (
    "model",
    "messages",
    "contents",
    "system",
    "system_instruction",
    "stream",
    "timeout",
    "http_options",
    "max_tokens",
    "max_completion_tokens",
    "max_output_tokens",
)


class SettingsError(Exception):
    """Raised at startup when configuration is missing or invalid."""


@dataclass(frozen=True)
class Route:
    name: str
    provider: str
    model: str
    max_output_tokens: int
    timeout_seconds: float
    params: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Settings:
    app_release: str
    port: int
    chat_request_timeout_seconds: float
    compact_request_timeout_seconds: float
    models_config_path: Path
    prompt_dir: Path
    routes: dict[str, Route]
    provider_api_keys: dict[str, str]
    posthog_api_key: str | None
    posthog_host: str | None

    def route(self, name: str) -> Route:
        try:
            return self.routes[name]
        except KeyError as e:
            raise SettingsError(f"unknown model route: {name}") from e


def load_env_file(path: Path) -> None:
    """Loads KEY=VALUE lines into os.environ without overriding existing variables."""
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key, value)


def _env(name: str, default: str | None = None) -> str | None:
    value = os.environ.get(name)
    if value is None or value.strip() == "":
        return default
    return value.strip()


def _key(name: str) -> str | None:
    """A secret key, named DEV_<name> or PROD_<name>. A deployment sets only its own; with both
    set (a local .env.local) the dev key wins, so local runs never spend or record as prod."""
    return _env(f"DEV_{name}") or _env(f"PROD_{name}")


def _float_env(name: str, default: float, missing: list[str]) -> float:
    raw = _env(name)
    if raw is None:
        return default
    try:
        return float(raw)
    except ValueError:
        missing.append(f"{name} (not a number)")
        return default


def load_routes(path: Path, missing: list[str]) -> dict[str, Route]:
    if not path.is_file():
        missing.append(f"model config file {path}")
        return {}
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    routes: dict[str, Route] = {}
    raw_routes = data.get("routes") or {}
    raw_models = data.get("models") or {}
    # A request may name any entry under `models` (generation.model, 5-CONTRACT); the three
    # routes stay required. A route wins when a model has its name.
    entries = [("routes", name, raw_routes.get(name)) for name in ROUTE_NAMES]
    entries += [("models", str(name), raw) for name, raw in raw_models.items() if name not in ROUTE_NAMES]
    for section, name, raw in entries:
        if not isinstance(raw, dict):
            missing.append(f"{section}.{name} in {path.name}")
            continue
        problems = [
            k for k in ("provider", "model", "max_output_tokens", "timeout_seconds") if raw.get(k) in (None, "")
        ]
        if problems:
            missing.extend(f"{section}.{name}.{k} in {path.name}" for k in problems)
            continue
        params = raw.get("params") or {}
        if not isinstance(params, dict):
            missing.append(f"{section}.{name}.params must be a mapping in {path.name}")
            continue
        reserved = [k for k in RESERVED_PARAMS if k in params]
        if reserved:
            missing.extend(f"{section}.{name}.params.{k} is not allowed in {path.name}" for k in reserved)
            continue
        routes[name] = Route(
            name=name,
            provider=str(raw["provider"]),
            model=str(raw["model"]),
            max_output_tokens=int(raw["max_output_tokens"]),
            timeout_seconds=float(raw["timeout_seconds"]),
            params=dict(params),
        )
    return routes


def load_settings(env_file: Path | None = None) -> Settings:
    """Reads env vars and the route file. Raises SettingsError listing every missing item."""
    load_env_file(env_file if env_file is not None else ROOT_DIR / ".env.local")
    missing: list[str] = []

    models_config_path = Path(_env("MODELS_CONFIG_PATH", "config/models.yaml") or "")
    if not models_config_path.is_absolute():
        models_config_path = ROOT_DIR / models_config_path
    prompt_dir = Path(_env("PROMPT_DIR", "prompt") or "")
    if not prompt_dir.is_absolute():
        prompt_dir = ROOT_DIR / prompt_dir
    if not prompt_dir.is_dir():
        missing.append(f"prompt directory {prompt_dir}")

    routes = load_routes(models_config_path, missing)

    if prompt_dir.is_dir():
        for key in PROMPT_KEYS:
            try:
                load_prompt(key, prompt_dir)
            except TemplateError as e:
                missing.append(str(e))

    provider_api_keys: dict[str, str] = {}
    for route in routes.values():
        if route.provider == "fake":
            continue
        env_name = f"{route.provider.upper()}_API_KEY"
        api_key = _key(env_name)
        if api_key is None:
            item = f"DEV_{env_name} or PROD_{env_name}"
            if item not in missing:
                missing.append(item)
            continue
        provider_api_keys[route.provider] = api_key

    settings = Settings(
        app_release=_env("APP_RELEASE") or _env("RAILWAY_GIT_COMMIT_SHA") or "local",
        port=int(_env("PORT", "8100") or "8100"),
        chat_request_timeout_seconds=_float_env("CHAT_REQUEST_TIMEOUT_SECONDS", 90.0, missing),
        compact_request_timeout_seconds=_float_env("COMPACT_REQUEST_TIMEOUT_SECONDS", 60.0, missing),
        models_config_path=models_config_path,
        prompt_dir=prompt_dir,
        routes=routes,
        provider_api_keys=provider_api_keys,
        posthog_api_key=_key("POSTHOG_API_KEY"),
        posthog_host=_env("POSTHOG_HOST"),
    )
    if missing:
        raise SettingsError("missing configuration: " + ", ".join(missing))
    return settings
