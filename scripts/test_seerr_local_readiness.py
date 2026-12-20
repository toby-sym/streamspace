import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from scripts.seerr_local_readiness import check_readiness, local_status_url


class ReadinessHandler(BaseHTTPRequestHandler):
    status = 200
    body = {"version": "fixture", "commitTag": "fixture", "restartRequired": False}
    seen_path = None
    seen_auth_headers = None

    def do_GET(self):
        type(self).seen_path = self.path
        type(self).seen_auth_headers = (
            self.headers.get("Authorization"),
            self.headers.get("Cookie"),
        )
        body = json.dumps(type(self).body).encode()
        self.send_response(type(self).status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format, *_args):
        pass


class SeerrReadinessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), ReadinessHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def setUp(self):
        ReadinessHandler.status = 200
        ReadinessHandler.body = {
            "version": "fixture",
            "commitTag": "fixture",
            "restartRequired": False,
        }
        ReadinessHandler.seen_path = None
        ReadinessHandler.seen_auth_headers = None

    def test_ready_probe_uses_only_public_status_endpoint_without_auth(self):
        result = check_readiness(self.base_url)

        self.assertTrue(result.ready, result.message)
        self.assertEqual(
            ReadinessHandler.seen_path,
            "/api/v1/status?checkUpdateAvailable=false",
        )
        self.assertEqual(ReadinessHandler.seen_auth_headers, (None, None))

    def test_http_failure_is_reported_without_response_body(self):
        ReadinessHandler.status = 503
        result = check_readiness(self.base_url)

        self.assertFalse(result.ready)
        self.assertEqual(result.message, "status endpoint returned HTTP 503")

    def test_invalid_response_is_not_reported_as_ready(self):
        ReadinessHandler.body = {"version": "fixture"}
        result = check_readiness(self.base_url)

        self.assertFalse(result.ready)
        self.assertEqual(result.message, "status endpoint did not return Seerr readiness fields")

    def test_only_local_urls_without_credentials_are_accepted(self):
        for url in (
            "https://seerr.example.test",
            "http://name:private@127.0.0.1:5055",
            "http://127.0.0.1:5055/?key=private",
        ):
            with self.subTest(url=url):
                result = check_readiness(url)
                self.assertFalse(result.ready)
                self.assertNotIn("private", result.message)

    def test_status_url_keeps_local_base_path(self):
        self.assertEqual(
            local_status_url("http://localhost:5055/seerr/"),
            "http://localhost:5055/seerr/api/v1/status?checkUpdateAvailable=false",
        )


if __name__ == "__main__":
    unittest.main()
