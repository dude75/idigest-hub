"""URL import tasks and instance whitelist."""

from __future__ import annotations

import socket
from pathlib import Path

import pytest

from tests.conftest import (
    add_worker,
    create_tariff,
    default_tariff_id,
    err_code,
    login_ready,
    logout,
    seed_node_health,
    setup_admin,
    signup,
    wait_task,
)


@pytest.fixture(autouse=True)
def _reset_import_runner():
    from app.services.import_runner import reset_import_runner

    reset_import_runner()
    yield
    reset_import_runner()


def test_import_platform_catalog():
    from app.services.import_platforms import IMPORT_PLATFORM_CATALOG, default_allowed_extractors

    ids = {item["id"] for item in IMPORT_PLATFORM_CATALOG}
    assert ids == {"Youtube", "Rutube", "TikTok"}
    assert default_allowed_extractors() == ["Youtube", "Rutube", "TikTok"]


def test_import_platforms(client):
    setup_admin(client)
    tariff_id = default_tariff_id(client)
    assert signup(client, "platforms@example.com", "platformspass1", tariff_id).status_code == 200
    login_ready(client, "platforms@example.com", "platformspass1")
    response = client.get("/api/v1/import/platforms")
    assert response.status_code == 200
    payload = response.json()
    assert payload["enabled"] is True
    labels = {item["label"] for item in payload["platforms"]}
    assert labels == {"YouTube", "Rutube", "TikTok"}
    assert payload["download_proxy_required"] is False
    assert payload["download_proxy_available"] is True


def test_proxy_host_port():
    from app.services.download_proxy_health import proxy_host_port

    assert proxy_host_port("socks5://127.0.0.1:1080") == ("127.0.0.1", 1080)
    assert proxy_host_port("http://proxy.example:8080") == ("proxy.example", 8080)
    assert proxy_host_port("socks5://user@host:9999") == ("host", 9999)


def test_download_proxy_status_respects_enabled_flag():
    from unittest.mock import MagicMock

    from app.models import InstanceSettings
    from app.services.download_proxy_health import download_proxy_status, reset_download_proxy_health_cache

    reset_download_proxy_health_cache()
    db = MagicMock()
    settings = InstanceSettings(
        id=1,
        outbound_proxy_enabled=True,
        download_proxy_url="socks5://127.0.0.1:1080",
        download_proxy_enabled=False,
    )
    assert download_proxy_status(settings, db) == {
        "download_proxy_required": False,
        "download_proxy_available": True,
    }


def test_create_import_blocked_when_proxy_required_and_unavailable(client, monkeypatch):
    from app.services.download_proxy_health import reset_download_proxy_health_cache

    reset_download_proxy_health_cache()
    setup_admin(client)
    client.patch(
        "/api/v1/instance/settings",
        json={
            "download_proxy_url": "socks5://127.0.0.1:1",
            "outbound_proxy_enabled": True,
            "download_proxy_enabled": True,
        },
    )
    tariff_id = default_tariff_id(client)
    assert signup(client, "proxydown@example.com", "proxydownpass1", tariff_id).status_code == 200
    login_ready(client, "proxydown@example.com", "proxydownpass1")

    monkeypatch.setattr(
        "app.services.download_proxy_health.check_download_proxy_available",
        lambda *_args, **_kwargs: False,
    )
    reset_download_proxy_health_cache()

    platforms = client.get("/api/v1/import/platforms")
    assert platforms.status_code == 200
    body = platforms.json()
    assert body["download_proxy_required"] is True
    assert body["download_proxy_available"] is False

    response = client.post(
        "/api/v1/tasks/import",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
    )
    assert response.status_code == 503
    assert err_code(response) == "proxy_unavailable"


def test_create_import_allowed_when_proxy_not_required(client, monkeypatch):
    from app.services.download_proxy_health import reset_download_proxy_health_cache

    reset_download_proxy_health_cache()
    setup_admin(client)
    client.patch(
        "/api/v1/instance/settings",
        json={
            "download_proxy_url": "socks5://127.0.0.1:1",
            "download_proxy_enabled": False,
        },
    )
    tariff_id = default_tariff_id(client)
    assert signup(client, "noproxy@example.com", "noproxypass1", tariff_id).status_code == 200
    login_ready(client, "noproxy@example.com", "noproxypass1")

    monkeypatch.setattr(
        "app.services.download_proxy_health.check_download_proxy_available",
        lambda *_args, **_kwargs: False,
    )
    reset_download_proxy_health_cache()

    platforms = client.get("/api/v1/import/platforms")
    assert platforms.status_code == 200
    body = platforms.json()
    assert body["download_proxy_required"] is False
    assert body["download_proxy_available"] is True

    response = client.post(
        "/api/v1/tasks/import",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
    )
    assert response.status_code == 202
    assert response.json()["task_id"]


def test_import_disabled(client):
    setup_admin(client)
    tariff_id = default_tariff_id(client)
    patch = client.patch(
        "/api/v1/instance/settings",
        json={"import_enabled": False},
    )
    assert patch.status_code == 200
    logout(client)
    assert signup(client, "import@example.com", "importpass1", tariff_id).status_code == 200
    login_ready(client, "import@example.com", "importpass1")
    response = client.post(
        "/api/v1/tasks/import",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
    )
    assert response.status_code == 403
    assert err_code(response) == "import_disabled"


@pytest.mark.parametrize(
    "url",
    [
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1/",
        "http://10.0.0.1/",
        "https://evil.example.com/video/1",
    ],
)
def test_assert_import_fetch_allowed_blocks_unsafe(url):
    from app.services.url_import import UrlImportError, assert_import_fetch_allowed

    with pytest.raises(UrlImportError) as exc_info:
        assert_import_fetch_allowed(url, settings_allowed=["Youtube", "Rutube", "TikTok"])
    assert exc_info.value.code == "unsupported_host"


def test_assert_import_fetch_allowed_accepts_catalog_host():
    from app.services.url_import import assert_import_fetch_allowed

    cleaned = assert_import_fetch_allowed(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        settings_allowed=["Youtube"],
    )
    assert cleaned.startswith("https://")


def test_assert_import_fetch_allowed_blocks_dns_rebinding(monkeypatch):
    from app.services.url_import import UrlImportError, assert_import_fetch_allowed

    def fake_getaddrinfo(host, port, *args, **kwargs):
        return [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                ("127.0.0.1", port),
            )
        ]

    monkeypatch.setattr("app.services.url_import.socket.getaddrinfo", fake_getaddrinfo)

    with pytest.raises(UrlImportError) as exc_info:
        assert_import_fetch_allowed(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            settings_allowed=["Youtube"],
        )
    assert exc_info.value.code == "unsupported_host"
    assert exc_info.value.meta["reason"] == "blocked_address"
    assert exc_info.value.meta["resolved_ip"] == "127.0.0.1"


def test_assert_import_fetch_allowed_blocks_private_resolved_ip(monkeypatch):
    from app.services.url_import import UrlImportError, assert_import_fetch_allowed

    def fake_getaddrinfo(host, port, *args, **kwargs):
        return [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                ("10.0.0.5", port),
            )
        ]

    monkeypatch.setattr("app.services.url_import.socket.getaddrinfo", fake_getaddrinfo)

    with pytest.raises(UrlImportError) as exc_info:
        assert_import_fetch_allowed(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            settings_allowed=["Youtube"],
        )
    assert exc_info.value.meta["reason"] == "blocked_address"
    assert exc_info.value.meta["resolved_ip"] == "10.0.0.5"


def test_assert_import_fetch_allowed_blocks_dns_resolution_failure(monkeypatch):
    from app.services.url_import import UrlImportError, assert_import_fetch_allowed

    def fake_getaddrinfo(host, port, *args, **kwargs):
        raise socket.gaierror("Name or service not known")

    monkeypatch.setattr("app.services.url_import.socket.getaddrinfo", fake_getaddrinfo)

    with pytest.raises(UrlImportError) as exc_info:
        assert_import_fetch_allowed(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            settings_allowed=["Youtube"],
        )
    assert exc_info.value.meta["reason"] == "dns_resolution_failed"


def test_assert_import_fetch_allowed_respects_admin_whitelist():
    from app.services.url_import import UrlImportError, assert_import_fetch_allowed

    with pytest.raises(UrlImportError) as exc_info:
        assert_import_fetch_allowed(
            "https://www.tiktok.com/@user/video/1",
            settings_allowed=["Youtube"],
        )
    assert exc_info.value.code == "unsupported_host"
    assert exc_info.value.meta["reason"] == "disabled_by_admin"


def test_import_rejects_blocked_url_at_api(client):
    setup_admin(client)
    tariff_id = default_tariff_id(client)
    assert signup(client, "ssrf@example.com", "ssrfpass1234", tariff_id).status_code == 200
    login_ready(client, "ssrf@example.com", "ssrfpass1234")
    response = client.post(
        "/api/v1/tasks/import",
        json={"url": "http://169.254.169.254/latest/meta-data/"},
    )
    assert response.status_code == 400
    assert err_code(response) == "unsupported_host"


def test_import_invalid_url(client):
    setup_admin(client)
    tariff_id = default_tariff_id(client)
    assert signup(client, "badurl@example.com", "badurlpass1", tariff_id).status_code == 200
    login_ready(client, "badurl@example.com", "badurlpass1")
    response = client.post("/api/v1/tasks/import", json={"url": "not-a-url"})
    assert response.status_code == 400
    assert err_code(response) == "invalid_url"


def test_import_audio_bitrate_settings():
    from app.services.import_platforms import normalize_import_audio_bitrate_kbps
    from app.services.url_import import _audio_format_selector

    assert normalize_import_audio_bitrate_kbps(128) == 128
    assert normalize_import_audio_bitrate_kbps(0) == 0
    assert normalize_import_audio_bitrate_kbps(999) == 320
    assert _audio_format_selector(128) == "ba[abr<=128]/ba/b"
    assert _audio_format_selector(0) == "ba/b"


def test_youtube_client_attempts_skip_cookie_incompatible_clients(tmp_path):
    from app.services.url_import import _youtube_client_attempts

    cookies = tmp_path / "cookies.txt"
    cookies.write_text("# Netscape HTTP Cookie File\n")

    plain = _youtube_client_attempts("youtube.com")
    assert plain[0] == ["default"]
    assert ["android"] in plain
    assert ["ios"] in plain

    with_cookies = _youtube_client_attempts("youtube.com", cookies_path=str(cookies))
    assert ["default"] in with_cookies
    assert ["web"] in with_cookies
    assert all("android" not in clients and "ios" not in clients for clients in with_cookies)
    assert _youtube_client_attempts("rutube.ru") == (None,)


def test_format_unavailable_retries_next_youtube_client(monkeypatch):
    import sys
    import types

    from app.services.url_import import _run_ytdl

    monkeypatch.setattr("app.services.url_import._clear_ytdl_cache", lambda: None)
    calls: list[list[str] | None] = []

    class DownloadError(Exception):
        pass

    class ExtractorError(Exception):
        pass

    class DownloadCancelled(Exception):
        pass

    class FakeYDL:
        def __init__(self, opts):
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def extract_info(self, url, download=False):
            clients = (self.opts.get("extractor_args") or {}).get("youtube", {}).get("player_client")
            calls.append(clients)
            if clients == ["default"]:
                raise DownloadError(
                    "ERROR: [youtube] abc: Requested format is not available. "
                    "Use --list-formats for a list of available formats"
                )
            return {"id": "abc"}

        def close(self):
            return None

    fake_utils = types.ModuleType("yt_dlp.utils")
    fake_utils.DownloadError = DownloadError
    fake_utils.ExtractorError = ExtractorError
    fake_utils.DownloadCancelled = DownloadCancelled
    fake_ydl = types.ModuleType("yt_dlp")
    fake_ydl.YoutubeDL = FakeYDL
    fake_ydl.utils = fake_utils
    monkeypatch.setitem(sys.modules, "yt_dlp", fake_ydl)
    monkeypatch.setitem(sys.modules, "yt_dlp.utils", fake_utils)

    info = _run_ytdl(
        "https://www.youtube.com/watch?v=abc",
        host="youtube.com",
        proxy=None,
        cookies_path=None,
        max_audio_bitrate_kbps=128,
        download=True,
        outtmpl="/tmp/unused.%(ext)s",
    )
    assert info["id"] == "abc"
    assert calls[0] == ["default"]
    assert calls[1] == ["default", "web_embedded"]


def test_ydl_opts_sorts_audio_by_language(tmp_path):
    from app.services.url_import import _ydl_opts

    opts = _ydl_opts(
        None,
        max_audio_bitrate_kbps=128,
        outtmpl=str(tmp_path / "clip.%(ext)s"),
        download=True,
    )
    assert opts["format"] == "ba[abr<=128]/ba/b"
    assert opts["format_sort"] == ["lang", "quality", "abr"]

    probe_opts = _ydl_opts(
        None,
        max_audio_bitrate_kbps=128,
        download=False,
    )
    assert probe_opts["skip_download"] is True
    assert probe_opts["format"] == "ba[abr<=128]/ba/b"
    assert "postprocessors" not in probe_opts


def test_import_max_concurrent_settings():
    from app.services.import_platforms import normalize_import_max_concurrent

    assert normalize_import_max_concurrent(2) == 2
    assert normalize_import_max_concurrent(None) == 2
    assert normalize_import_max_concurrent(0) == 1
    assert normalize_import_max_concurrent(99) == 16


def test_instance_telegram_and_outbound_proxy_settings(client):
    setup_admin(client)
    bad = client.patch(
        "/api/v1/instance/settings",
        json={"telegram_enabled": True},
    )
    assert bad.status_code == 400
    assert err_code(bad) == "validation_error"

    ok = client.patch(
        "/api/v1/instance/settings",
        json={
            "telegram_bot_token": "123456:ABC-DEF",
            "telegram_enabled": True,
            "telegram_use_proxy": True,
            "download_proxy_url": "socks5://127.0.0.1:1080",
            "outbound_proxy_enabled": True,
        },
    )
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["telegram_enabled"] is True
    assert body["telegram_bot_token_configured"] is True
    assert body["telegram_use_proxy"] is True
    assert body["outbound_proxy_enabled"] is True

    no_proxy = client.patch(
        "/api/v1/instance/settings",
        json={"telegram_use_proxy": True, "outbound_proxy_enabled": False},
    )
    assert no_proxy.status_code == 400


def test_instance_settings_import_max_concurrent(client):
    setup_admin(client)
    response = client.get("/api/v1/instance/settings")
    assert response.status_code == 200
    assert response.json()["import_max_concurrent"] == 2
    patch = client.patch("/api/v1/instance/settings", json={"import_max_concurrent": 4})
    assert patch.status_code == 200, patch.text
    assert patch.json()["import_max_concurrent"] == 4


def test_raise_ydl_error_maps_403():
    from app.services.url_import import UrlImportError, _raise_ydl_error

    try:
        _raise_ydl_error(
            Exception("HTTP Error 403: Forbidden"),
            host="youtube.com",
            proxy=None,
            youtube_client=["android"],
            youtube_clients_tried=[["default", "web_embedded"], ["android"]],
        )
    except UrlImportError as exc:
        assert exc.code == "video_unavailable"
        assert exc.meta["reason"] == "blocked_403"
        assert exc.meta["error_detail"] == "HTTP Error 403: Forbidden"
        assert exc.meta["youtube_client"] == ["android"]
        assert exc.meta["youtube_clients_tried"] == [["default", "web_embedded"], ["android"]]
    else:
        raise AssertionError("expected UrlImportError")


def test_import_task_saves_error_detail(client, monkeypatch):
    setup_admin(client)
    tariff_id = default_tariff_id(client)
    assert signup(client, "failimport@example.com", "failimportpass1", tariff_id).status_code == 200
    login_ready(client, "failimport@example.com", "failimportpass1")

    from app.services.url_import import UrlImportError

    def fake_download(url, **kwargs):
        raise UrlImportError(
            "video_unavailable",
            meta={
                "host": "youtube.com",
                "reason": "blocked_403",
                "error_detail": "HTTP Error 403: Forbidden",
                "youtube_clients_tried": [["default", "web_embedded"], ["android"], ["ios"]],
            },
        )

    monkeypatch.setattr("app.services.import_runner.download_audio", fake_download)

    created = client.post(
        "/api/v1/tasks/import",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
    )
    assert created.status_code == 202
    task_id = created.json()["task_id"]

    import time

    body = None
    for _ in range(100):
        polled = client.get(f"/api/v1/tasks/{task_id}")
        assert polled.status_code == 200
        body = polled.json()
        if body["status"] in {"success", "error"}:
            break
        time.sleep(0.05)

    assert body is not None
    assert body["status"] == "error"
    assert body["error"]["code"] == "video_unavailable"
    assert body["meta"]["reason"] == "blocked_403"
    assert body["meta"]["error_detail"] == "HTTP Error 403: Forbidden"
    assert body["meta"]["youtube_clients_tried"] == [["default", "web_embedded"], ["android"], ["ios"]]
    assert body["meta"]["stage"] == "error"


def test_effective_download_proxy_respects_enabled_flag():
    from unittest.mock import MagicMock

    from app.models import InstanceSettings
    from app.services.import_platforms import effective_download_proxy

    db = MagicMock()
    settings = InstanceSettings(
        id=1,
        outbound_proxy_enabled=True,
        download_proxy_url="socks5://127.0.0.1:1080",
        download_proxy_enabled=False,
    )
    assert effective_download_proxy(settings, db) is None
    settings.download_proxy_enabled = True
    assert effective_download_proxy(settings, db) == "socks5://127.0.0.1:1080"


def test_normalize_download_proxy_url():
    from app.services.import_platforms import normalize_download_proxy_url

    assert normalize_download_proxy_url("socks5://127.0.0.1: 12334") == "socks5://127.0.0.1:12334"
    assert normalize_download_proxy_url("  socks5://user@host:1080  ") == "socks5://user@host:1080"
    assert normalize_download_proxy_url("host:1080") == "socks5://host:1080"
    assert normalize_download_proxy_url("http://proxy.example:8080") == "http://proxy.example:8080"
    assert normalize_download_proxy_url("https://user@proxy.example:8443") == "https://user@proxy.example:8443"


def test_instance_settings_import_whitelist(client):
    setup_admin(client)
    response = client.get("/api/v1/instance/settings")
    assert response.status_code == 200
    platforms = response.json()["import_platforms"]
    assert any(item["id"] == "Youtube" and item["enabled"] for item in platforms)
    patch = client.patch(
        "/api/v1/instance/settings",
        json={
            "import_allowed_extractors": ["Youtube", "Rutube"],
            "download_proxy_url": "socks5://127.0.0.1:1080",
        },
    )
    assert patch.status_code == 200, patch.text
    body = patch.json()
    enabled = {item["id"] for item in body["import_platforms"] if item["enabled"]}
    assert enabled == {"Youtube", "Rutube"}
    assert body["download_proxy_configured"] is True
    assert body["download_proxy_url"] == "socks5://127.0.0.1:1080"
    assert body["download_proxy_enabled"] is False
    enabled = client.patch(
        "/api/v1/instance/settings",
        json={"outbound_proxy_enabled": True, "download_proxy_enabled": True},
    )
    assert enabled.status_code == 200, enabled.text
    assert enabled.json()["download_proxy_enabled"] is True
    cleared = client.patch(
        "/api/v1/instance/settings",
        json={"download_proxy_url": ""},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["download_proxy_enabled"] is False
    blocked = client.patch(
        "/api/v1/instance/settings",
        json={"download_proxy_enabled": True},
    )
    assert blocked.status_code == 400
    assert err_code(blocked) == "validation_error"
    spaced = client.patch(
        "/api/v1/instance/settings",
        json={"download_proxy_url": "socks5://127.0.0.1: 12345"},
    )
    assert spaced.status_code == 200, spaced.text
    assert spaced.json()["download_proxy_url"] == "socks5://127.0.0.1:12345"
    bad = client.patch(
        "/api/v1/instance/settings",
        json={"import_allowed_extractors": ["NotAPlatform"]},
    )
    assert bad.status_code == 400
    assert err_code(bad) == "validation_error"


def test_import_task_success(client, tmp_path, monkeypatch):
    setup_admin(client)
    tariff_id = default_tariff_id(client)
    assert signup(client, "okimport@example.com", "okimportpass1", tariff_id).status_code == 200
    login_ready(client, "okimport@example.com", "okimportpass1")

    source = tmp_path / "clip.mp3"
    source.write_bytes(b"ID3" + b"\x00" * 128)

    from app.services.url_import import ImportResult

    def fake_download(url, **kwargs):
        return ImportResult(
            source_path=source,
            suffix=".mp3",
            original_filename="Sample Video.mp3",
            title="Sample Video",
            duration_sec=42.0,
            extractor_key="Youtube",
            host="youtube.com",
            platform_label="YouTube",
        )

    monkeypatch.setattr("app.services.import_runner.download_audio", fake_download)

    created = client.post(
        "/api/v1/tasks/import",
        json={
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "user_tags": ["Project Alpha"],
        },
    )
    assert created.status_code == 202, created.text
    task_id = created.json()["task_id"]

    import time

    body = None
    for _ in range(100):
        polled = client.get(f"/api/v1/tasks/{task_id}")
        assert polled.status_code == 200, polled.text
        body = polled.json()
        if body["status"] in {"success", "error"}:
            break
        time.sleep(0.05)

    assert body is not None
    assert body["status"] == "success", body
    assert body["audio_id"]
    audio = client.get(f"/api/v1/audios/{body['audio_id']}")
    assert audio.status_code == 200
    assert audio.json()["filename"] == "Sample Video.mp3"
    assert audio.json()["source_url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    listed = client.get("/api/v1/audios")
    assert listed.status_code == 200
    match = next(item for item in listed.json()["items"] if item["id"] == body["audio_id"])
    assert match["source_url"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert {t["name"] for t in audio.json().get("user_tags") or []} == {"youtube", "Project Alpha"}


def test_import_with_transcribe_chains_follow_up(client, tmp_path, monkeypatch, fake_workers):
    setup_admin(client)
    worker = add_worker(client)
    seed_node_health(worker["id"])
    tariff_id = default_tariff_id(client)
    assert signup(client, "pipeimport@example.com", "pipeimportpass1", tariff_id).status_code == 200
    login_ready(client, "pipeimport@example.com", "pipeimportpass1")

    source = tmp_path / "clip.mp3"
    source.write_bytes(b"ID3" + b"\x00" * 128)

    from app.services.url_import import ImportResult

    def fake_download(url, **kwargs):
        return ImportResult(
            source_path=source,
            suffix=".mp3",
            original_filename="Sample Video.mp3",
            title="Sample Video",
            duration_sec=42.0,
            extractor_key="Youtube",
            host="youtube.com",
            platform_label="YouTube",
        )

    monkeypatch.setattr("app.services.import_runner.download_audio", fake_download)
    fake_workers.transcribe_mode = "success"

    created = client.post(
        "/api/v1/tasks/import",
        json={
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "transcribe": True,
        },
    )
    assert created.status_code == 202, created.text
    import_id = created.json()["task_id"]
    body = wait_task(client, import_id, status="success")
    assert body["audio_id"]
    follow_up_id = body["meta"]["follow_up_task_id"]
    assert follow_up_id
    follow_up = wait_task(client, follow_up_id, status="success")
    assert follow_up["transcript_id"]


def test_import_unsupported_extractor(client):
    setup_admin(client)
    client.patch(
        "/api/v1/instance/settings",
        json={"import_allowed_extractors": ["Youtube"]},
    )
    tariff_id = default_tariff_id(client)
    assert signup(client, "tiktok@example.com", "tiktokpass1", tariff_id).status_code == 200
    login_ready(client, "tiktok@example.com", "tiktokpass1")

    response = client.post(
        "/api/v1/tasks/import",
        json={"url": "https://www.tiktok.com/@user/video/1"},
    )
    assert response.status_code == 400
    assert err_code(response) == "unsupported_host"


def test_pick_import_source_prefers_largest_mp3(tmp_path):
    from app.services.url_import import _pick_import_source

    (tmp_path / "00000000-0000-0123-abcd-000000000000.info.json").write_text("{}")
    (tmp_path / "00000000-0000-0123-abcd-000000000000.jpeg").write_bytes(b"\xff" * 32)
    small = tmp_path / "00000000-0000-0123-abcd-000000000000.mp3"
    large = tmp_path / "00000000-0000-0123-abcd-000000000001.mp3"
    small.write_bytes(b"ID3" + b"\x00" * 64)
    large.write_bytes(b"ID3" + b"\x00" * 4096)

    picked = _pick_import_source(tmp_path)
    assert picked == large


def test_pick_import_source_prefers_valid_webm_over_fake_mp3(tmp_path):
    from app.services.url_import import _pick_import_source

    fake_mp3 = tmp_path / "clip.mp3"
    fake_mp3.write_bytes(b"not-really-mp3" + b"\x00" * 4096)
    webm = tmp_path / "clip.webm"
    webm.write_bytes(b"\x1a\x45\xdf\xa3" + b"\x00" * 512)

    picked = _pick_import_source(tmp_path)
    assert picked == webm


def test_finalize_import_artifact_keeps_webm_without_reencode(tmp_path):
    from app.services.url_import import _finalize_import_artifact

    source = tmp_path / "clip.webm"
    source.write_bytes(b"\x1a\x45\xdf\xa3" + b"\x00" * 512)
    path, suffix, name = _finalize_import_artifact(
        source,
        tmp_path,
        title="My Video",
        max_audio_bitrate_kbps=128,
    )
    assert path == source
    assert suffix == ".webm"
    assert name == "My Video.webm"


def test_finalize_import_artifact_sniffs_mp3_extension(tmp_path):
    from app.services.url_import import _finalize_import_artifact

    source = tmp_path / "clip.mp3"
    source.write_bytes(b"ID3" + b"\x00" * 128)
    path, suffix, name = _finalize_import_artifact(
        source,
        tmp_path,
        title=None,
        max_audio_bitrate_kbps=128,
    )
    assert suffix == ".mp3"
    assert name.endswith(".mp3")


def test_download_audio_payload_too_large_uses_largest_artifact(monkeypatch):
    from pathlib import Path

    from app.services.url_import import UrlImportError, download_audio

    def fake_probe(url, **kwargs):
        return {
            "extractor_key": "Rutube",
            "platform_label": "Rutube",
            "host": "rutube.ru",
            "title": "Clip",
            "duration_sec": 30.0,
        }

    def fake_ytdl(url, *, outtmpl=None, download=False, **kwargs):
        assert download is True
        assert outtmpl is not None
        parent = Path(outtmpl).parent
        (parent / "00000000-0000-0123-abcd-000000000000.info.json").write_text("{}")
        (parent / "00000000-0000-0123-abcd-000000000000.jpeg").write_bytes(b"\xff" * 64)
        (parent / "00000000-0000-0123-abcd-000000000000.mp3").write_bytes(b"ID3" + b"\x00" * 512)
        return {}

    monkeypatch.setattr("app.services.url_import.probe_url", fake_probe)
    monkeypatch.setattr("app.services.url_import._run_ytdl", fake_ytdl)

    with pytest.raises(UrlImportError) as exc:
        download_audio(
            "https://rutube.ru/video/abc/",
            settings_allowed=["Rutube"],
            proxy=None,
            max_audio_bitrate_kbps=64,
            max_bytes=256,
        )
    assert exc.value.code == "payload_too_large"
    assert exc.value.meta["bytes"] > 256


def test_duration_sec_from_info_prefers_top_level():
    from app.services.url_import import _duration_sec_from_info

    assert _duration_sec_from_info({"duration": 491}) == 491.0
    assert _duration_sec_from_info({"duration": 0, "formats": [{"duration": 120.0}]}) == 120.0


def test_reject_import_over_size_limit_uses_source_filesize():
    from app.services.url_import import UrlImportError, _reject_import_over_size_limit

    with pytest.raises(UrlImportError) as exc:
        _reject_import_over_size_limit(
            max_bytes=1024,
            duration_sec=None,
            max_audio_bitrate_kbps=64,
            host="rutube.ru",
            estimated_source_bytes=4096,
        )
    assert exc.value.code == "payload_too_large"
    assert exc.value.meta["reason"] == "source_filesize"


def test_import_progress_hook_byte_cap_and_cancel():
    from app.services.url_import import UrlImportError, _import_progress_hook

    hook = _import_progress_hook(host="rutube.ru", max_bytes=1000, is_canceled=None)
    hook({"status": "downloading", "downloaded_bytes": 500})
    with pytest.raises(UrlImportError) as exc:
        hook({"status": "downloading", "downloaded_bytes": 1001})
    assert exc.value.code == "payload_too_large"
    assert exc.value.meta["reason"] == "download_byte_cap"

    canceled = {"value": False}
    cancel_hook = _import_progress_hook(
        host="rutube.ru",
        max_bytes=0,
        is_canceled=lambda: canceled["value"],
    )
    canceled["value"] = True
    with pytest.raises(UrlImportError) as exc:
        cancel_hook({"status": "downloading", "downloaded_bytes": 1})
    assert exc.value.code == "canceled"


def test_ydl_opts_registers_progress_hook_for_cancel_only():
    from app.services.url_import import _ydl_opts

    opts = _ydl_opts(
        None,
        host="rutube.ru",
        download=True,
        max_bytes=0,
        is_canceled=lambda: False,
    )
    assert "progress_hooks" in opts
    assert len(opts["progress_hooks"]) == 1


def test_download_audio_rejects_truncated_mp3(monkeypatch):
    from pathlib import Path

    from app.services.url_import import UrlImportError, download_audio

    def fake_probe(url, **kwargs):
        return {
            "extractor_key": "Rutube",
            "platform_label": "Rutube",
            "host": "rutube.ru",
            "title": "Clip",
            "duration_sec": 600.0,
            "estimated_source_bytes": None,
        }

    def fake_ytdl(url, *, outtmpl=None, download=False, **kwargs):
        assert download is True
        parent = Path(outtmpl).parent
        (parent / "clip.mp3").write_bytes(b"ID3" + b"\x00" * 32_000)
        return {}

    monkeypatch.setattr("app.services.url_import.probe_url", fake_probe)
    monkeypatch.setattr("app.services.url_import._run_ytdl", fake_ytdl)

    with pytest.raises(UrlImportError) as exc:
        download_audio(
            "https://rutube.ru/video/abc/",
            settings_allowed=["Rutube"],
            proxy=None,
            max_audio_bitrate_kbps=64,
            max_bytes=50_000_000,
        )
    assert exc.value.code == "download_failed"
    assert exc.value.meta.get("reason") == "incomplete_download"


def test_download_audio_rejects_by_duration_before_download(monkeypatch):
    from app.services.url_import import UrlImportError, download_audio

    def fake_probe(url, **kwargs):
        return {
            "extractor_key": "Rutube",
            "platform_label": "Rutube",
            "host": "rutube.ru",
            "title": "Long stream",
            "duration_sec": 3600.0,
        }

    def fail_ytdl(*args, **kwargs):
        raise AssertionError("yt-dlp download should not run when duration exceeds cap")

    monkeypatch.setattr("app.services.url_import.probe_url", fake_probe)
    monkeypatch.setattr("app.services.url_import._run_ytdl", fail_ytdl)

    with pytest.raises(UrlImportError) as exc:
        download_audio(
            "https://rutube.ru/video/abc/",
            settings_allowed=["Rutube"],
            proxy=None,
            max_audio_bitrate_kbps=64,
            max_bytes=1024,
        )
    assert exc.value.code == "payload_too_large"


def test_import_task_payload_too_large_after_download(client, tmp_path, monkeypatch):
    from app.services.url_import import ImportResult

    setup_admin(client)
    tiny = create_tariff(client, name="TinyImport", max_upload_bytes=256)
    logout(client)
    assert signup(client, "tinyimport@example.com", "tinyimportpass1", tiny["id"]).status_code == 200
    login_ready(client, "tinyimport@example.com", "tinyimportpass1")

    source = tmp_path / "big.mp3"
    source.write_bytes(b"ID3" + b"\x00" * 512)

    def fake_download(url, **kwargs):
        assert kwargs["max_bytes"] == 256
        return ImportResult(
            source_path=source,
            suffix=".mp3",
            original_filename="big.mp3",
            title="Big",
            duration_sec=10.0,
            extractor_key="Rutube",
            host="rutube.ru",
            platform_label="Rutube",
        )

    monkeypatch.setattr("app.services.import_runner.download_audio", fake_download)

    created = client.post(
        "/api/v1/tasks/import",
        json={"url": "https://rutube.ru/video/abc123/"},
    )
    assert created.status_code == 202, created.text
    body = wait_task(client, created.json()["task_id"], status="error")
    assert body["error"]["code"] == "payload_too_large"
    assert body["max_upload_bytes"] == 256
    assert body["meta"].get("max_bytes") == 256


def test_cleanup_import_path_removes_nonempty_dir(tmp_path):
    from app.config import Settings
    from app.paths import make_hub_import_tmpdir
    from app.services.url_import import cleanup_import_path

    settings = Settings(DATA_DIR=str(tmp_path))
    import_dir = make_hub_import_tmpdir(settings)
    (import_dir / "clip.mp3").write_bytes(b"ID3")
    (import_dir / "sidecar.json").write_text("{}")

    cleanup_import_path(import_dir / "clip.mp3")

    assert not import_dir.exists()


def test_download_audio_ytdl_failure_removes_import_tmpdir(tmp_path, monkeypatch):
    from app.config import get_settings
    from app.services.url_import import UrlImportError, download_audio

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()

    def fake_probe(url, **kwargs):
        return {
            "extractor_key": "Rutube",
            "platform_label": "Rutube",
            "host": "rutube.ru",
            "title": "Clip",
            "duration_sec": 30.0,
        }

    def fail_ytdl(*args, **kwargs):
        raise RuntimeError("network down")

    monkeypatch.setattr("app.services.url_import.probe_url", fake_probe)
    monkeypatch.setattr("app.services.url_import._run_ytdl", fail_ytdl)

    with pytest.raises(RuntimeError):
        download_audio(
            "https://rutube.ru/video/abc/",
            settings_allowed=["Rutube"],
            proxy=None,
            max_bytes=1_000_000,
        )

    assert list((tmp_path / "tmp").glob("hub-import-*")) == []


def test_ydl_opts_does_not_override_ytdlp_cachedir(tmp_path, monkeypatch):
    import os

    from app.config import get_settings
    from app.paths import configure_ytdlp_cache_environment
    from app.services.url_import import _ydl_opts

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    configure_ytdlp_cache_environment(get_settings())

    opts = _ydl_opts(None, host="rutube.ru", download=False)
    assert "cachedir" not in opts
    assert os.environ["XDG_CACHE_HOME"] == str(tmp_path / "tmp" / "cache")


def test_download_audio_payload_too_large_cleans_import_tmpdir(tmp_path, monkeypatch):
    from app.config import get_settings
    from app.services.url_import import UrlImportError, download_audio

    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    get_settings.cache_clear()

    def fake_probe(url, **kwargs):
        return {
            "extractor_key": "Rutube",
            "platform_label": "Rutube",
            "host": "rutube.ru",
            "title": "Clip",
            "duration_sec": 30.0,
        }

    def fake_ytdl(url, *, outtmpl=None, download=False, **kwargs):
        parent = Path(outtmpl).parent
        (parent / "clip.mp3").write_bytes(b"ID3" + b"\x00" * 512)
        return {}

    monkeypatch.setattr("app.services.url_import.probe_url", fake_probe)
    monkeypatch.setattr("app.services.url_import._run_ytdl", fake_ytdl)

    with pytest.raises(UrlImportError) as exc:
        download_audio(
            "https://rutube.ru/video/abc/",
            settings_allowed=["Rutube"],
            proxy=None,
            max_bytes=256,
        )
    assert exc.value.code == "payload_too_large"
    assert list((tmp_path / "tmp").glob("hub-import-*")) == []
