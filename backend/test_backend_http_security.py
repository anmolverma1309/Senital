import threading
import unittest
from http.server import HTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

from main import Handler
from server_config import (
    DEFAULT_LOCAL_ORIGINS,
    BackendConfigurationError,
    load_backend_config,
)

LOCAL_OPENER = build_opener(ProxyHandler({}))


class BackendConfigurationTests(unittest.TestCase):
    def test_defaults_to_loopback_and_known_local_frontend_origins(self):
        config = load_backend_config({})

        self.assertEqual(config.host, "127.0.0.1")
        self.assertEqual(config.port, 8010)
        self.assertEqual(config.allowed_origins, DEFAULT_LOCAL_ORIGINS)

    def test_remote_bind_is_rejected_even_when_origins_are_configured(self):
        with self.assertRaisesRegex(BackendConfigurationError, "local-only"):
            load_backend_config(
                {
                    "GRID_BACKEND_HOST": "0.0.0.0",
                    "GRID_BACKEND_ALLOWED_ORIGINS": "https://grid.example.com",
                }
            )

    def test_cors_requires_exact_loopback_origins_and_rejects_wildcards(self):
        config = load_backend_config(
            {"GRID_BACKEND_ALLOWED_ORIGINS": "http://localhost:5173,http://127.0.0.1:3000"}
        )
        self.assertEqual(
            config.allowed_origins,
            frozenset({"http://localhost:5173", "http://127.0.0.1:3000"}),
        )

        for origin in ("*", "https://grid.example.com", "http://localhost:5173/path"):
            with self.subTest(origin=origin):
                with self.assertRaises(BackendConfigurationError):
                    load_backend_config({"GRID_BACKEND_ALLOWED_ORIGINS": origin})


class BackendHttpSecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        cls.server.allowed_origins = DEFAULT_LOCAL_ORIGINS
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def test_permitted_local_origin_can_read_simulation_endpoint(self):
        request = Request(
            f"{self.base_url}/polar-simulation?scenario=polar-storm",
            headers={"Origin": "http://localhost:5173"},
        )

        with LOCAL_OPENER.open(request, timeout=2) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(
                response.headers.get("Access-Control-Allow-Origin"), "http://localhost:5173"
            )
            self.assertEqual(response.headers.get("Vary"), "Origin")
            payload = response.read().decode()
        self.assertIn('"scenario": "polar-storm"', payload)

    def test_unlisted_origin_is_rejected_without_cors_permission(self):
        request = Request(
            f"{self.base_url}/polar-simulation?scenario=nominal",
            headers={"Origin": "https://attacker.example"},
        )

        with patch("main.polar_simulation") as simulation:
            with self.assertRaises(HTTPError) as caught:
                LOCAL_OPENER.open(request, timeout=2)
            simulation.assert_not_called()
        self.assertEqual(caught.exception.code, 403)
        self.assertIsNone(caught.exception.headers.get("Access-Control-Allow-Origin"))

    def test_cli_style_request_without_origin_still_gets_health_response(self):
        with LOCAL_OPENER.open(f"{self.base_url}/health", timeout=2) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), None)
            self.assertEqual(response.headers.get("Content-Type"), "application/json")

    def test_preflight_allows_only_a_listed_origin(self):
        allowed = Request(
            f"{self.base_url}/polar-simulation",
            method="OPTIONS",
            headers={"Origin": "http://127.0.0.1:4173"},
        )
        with LOCAL_OPENER.open(allowed, timeout=2) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), "http://127.0.0.1:4173")

        denied = Request(
            f"{self.base_url}/polar-simulation",
            method="OPTIONS",
            headers={"Origin": "https://attacker.example"},
        )
        with self.assertRaises(HTTPError) as caught:
            LOCAL_OPENER.open(denied, timeout=2)
        self.assertEqual(caught.exception.code, 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
