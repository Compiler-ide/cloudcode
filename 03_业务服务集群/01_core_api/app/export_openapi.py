"""Export OpenAPI schema to docs. Run: uv run python -m app.export_openapi"""
from __future__ import annotations

import json
from pathlib import Path

from .config import APP_VERSION, REPO_ROOT
from .main import app

TARGET = REPO_ROOT / "00_产品与架构设计" / "04_接口契约" / f"openapi_v{APP_VERSION}.json"


def main() -> None:
    schema = app.openapi()
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(json.dumps(schema, ensure_ascii=False, indent=2), encoding="utf-8")
    paths = schema.get("paths", {})
    print(f"wrote {TARGET} paths={len(paths)} version={schema.get('info', {}).get('version')}")


if __name__ == "__main__":
    main()
