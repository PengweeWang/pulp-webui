"""Application configuration loaded from environment variables or .env."""

from functools import lru_cache
from pathlib import Path
import secrets

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="WEBUI_", env_file=".env", extra="ignore")

    pulp_url: str = "http://127.0.0.1:18086"
    pulp_public_url: str = ""
    pulp_username: str = "admin"
    pulp_password: str = "TestPassword123!"
    pulp_insecure_ssl: bool = False

    admin_password: str = ""
    session_secret: str = ""
    session_ttl_seconds: int = 86400
    cookie_secure: bool = False

    import_dir: Path = Path("/tmp/pulp-import")
    data_dir: Path = Path("/tmp/pulp-webui-data")
    static_dir: Path | None = None

    skopeo_bin: str = "skopeo"
    upload_chunk_size: int = 5 * 1024 * 1024  # 5 MiB

    def resolved_admin_password(self) -> str:
        return self.admin_password or self.pulp_password

    def resolved_session_secret(self) -> str:
        if self.session_secret:
            return self.session_secret
        self.data_dir.mkdir(parents=True, exist_ok=True)
        secret_file = self.data_dir / ".session_secret"
        if secret_file.exists():
            return secret_file.read_text(encoding="utf-8").strip()
        secret = secrets.token_hex(32)
        secret_file.write_text(secret, encoding="utf-8")
        secret_file.chmod(0o600)
        return secret

    @property
    def db_path(self) -> Path:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        return self.data_dir / "webui.db"

    @property
    def temp_upload_dir(self) -> Path:
        path = self.data_dir / "temp-uploads"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def conda_cache_dir(self) -> Path:
        path = self.data_dir / "conda-cache"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def uv_manifest_dir(self) -> Path:
        path = self.data_dir / "uv-manifests"
        path.mkdir(parents=True, exist_ok=True)
        return path


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    settings.import_dir.mkdir(parents=True, exist_ok=True)
    return settings
