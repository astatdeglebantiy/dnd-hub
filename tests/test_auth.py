from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from litestar.testing import TestClient

from app import create_app
from auth_providers import OAUTH

ORIGIN = "https://salt-dice.test"
CONFIG = {
    "DND_HUB_ORIGIN": ORIGIN,
    "DND_HUB_DISCORD_CLIENT_ID": "discord-id",
    "DND_HUB_DISCORD_CLIENT_SECRET": "discord-secret",
    "DND_HUB_GOOGLE_CLIENT_ID": "google-id",
    "DND_HUB_GOOGLE_CLIENT_SECRET": "google-secret",
    "DND_HUB_SMTP_HOST": "smtp.test",
    "DND_HUB_SMTP_FROM": "salt-dice@example.org",
}


class AuthTest(TestCase):
    def setUp(self) -> None:
        self.enterContext(patch.dict("os.environ", CONFIG))
        directory = self.enterContext(TemporaryDirectory())
        self.client = self.enterContext(
            TestClient(create_app(Path(directory)), base_url=ORIGIN)
        )
        self.client.follow_redirects = False

    def start(self, provider: str, **fields: str) -> httpx.Response:
        response = self.client.post(
            "/auth/start", data={"provider": provider, **fields}, headers={"Origin": ORIGIN},
        )
        self.assertEqual(response.status_code, 303)
        return response

    def oauth_callback(self, provider: str, invite: str = "") -> str:
        response = self.start(provider, invite=invite)
        authorize = urlsplit(response.headers["location"])
        params = parse_qs(authorize.query)
        config = OAUTH[provider]
        self.assertEqual(authorize._replace(query="").geturl(), config.authorize_url)
        self.assertEqual(params["scope"], [config.scope])

        def provider_response(request: httpx.Request) -> httpx.Response:
            if request.url == config.token_url:
                self.assertEqual(request.method, "POST")
                data = parse_qs(request.content.decode())
                self.assertEqual(data["code"], ["provider-code"])
                self.assertEqual(data["redirect_uri"], [f"{ORIGIN}/auth/{provider}/callback"])
                self.assertEqual("code_verifier" in data, config.pkce)
                return httpx.Response(200, json={"access_token": "provider-token"})
            self.assertEqual(request.url, config.identity_url)
            self.assertEqual(request.headers["authorization"], "Bearer provider-token")
            return httpx.Response(200, json={config.subject_field: "provider-id"})

        path = f"/auth/{provider}/callback"
        with patch("auth_providers.httpx.AsyncClient", return_value=httpx.AsyncClient(
            transport=httpx.MockTransport(provider_response),
        )):
            callback = self.client.get(path, params={"state": params["state"][0], "code": "provider-code"})
        self.assertEqual(callback.status_code, 303)
        return callback.headers["location"]

    def test_discord_registration_requires_invite_and_existing_account_can_sign_in(self) -> None:
        self.assertEqual(self.oauth_callback("discord"), "/login?status=invite")
        invitation = self.client.app.state.accounts.issue_invitation()
        self.assertEqual(self.oauth_callback("discord", invitation), "/account")
        self.assertIn("Discord", self.client.get("/account").text)
        self.assertEqual(self.client.post("/auth/logout", headers={"Origin": ORIGIN}).status_code, 303)
        self.assertEqual(self.client.get("/account").headers["location"], "/login")
        self.assertEqual(self.oauth_callback("discord"), "/account")

    def test_google_uses_own_identity_and_requires_own_invitation(self) -> None:
        invitation = self.client.app.state.accounts.issue_invitation()
        self.assertEqual(self.oauth_callback("discord", invitation), "/account")
        self.assertEqual(self.oauth_callback("google", invitation), "/login?status=invite")
        self.assertEqual(
            self.oauth_callback("google", self.client.app.state.accounts.issue_invitation()), "/account",
        )
        self.assertIn("Google", self.client.get("/account").text)

    def test_oauth_state_is_bound_to_browser_and_consumed_once(self) -> None:
        response = self.start("discord")
        state = parse_qs(urlsplit(response.headers["location"]).query)["state"][0]
        path = f"/auth/discord/callback?state={state}"
        browser_cookie = self.client.cookies.get("dnd_flow")
        self.client.cookies.clear()
        self.assertEqual(self.client.get(path).headers["location"], "/login?status=expired")
        self.client.cookies.set("dnd_flow", browser_cookie)
        self.assertEqual(self.client.get(path).headers["location"], "/login?status=failed")
        self.assertEqual(self.client.get(path).headers["location"], "/login?status=expired")

    def test_email_link_is_single_use_and_rate_limited(self) -> None:
        invitation = self.client.app.state.accounts.issue_invitation()
        with patch("auth.send_login_email") as mail:
            self.start("email", invite=invitation, email="player@Example.org")
            self.start("email", invite=invitation, email="player@example.org")
        mail.assert_called_once()
        recipient, link = mail.call_args.args
        self.assertEqual(recipient, "player@example.org")
        response = self.client.get(link)
        self.assertEqual(response.headers["location"], "/account")
        self.assertIn("HttpOnly", response.headers["set-cookie"])
        self.assertIn("Secure", response.headers["set-cookie"])
        self.assertEqual(self.client.get(link).headers["location"], "/login?status=expired")
        self.assertIn("Email", self.client.get("/account").text)

    def test_login_form_can_send_origin_without_leaking_referrer_to_providers(self) -> None:
        response = self.client.get("/login")
        self.assertEqual(response.headers["referrer-policy"], "same-origin")
        self.assertEqual(self.start("discord").headers["referrer-policy"], "no-referrer")

    def test_cross_origin_login_and_logout_are_rejected(self) -> None:
        for path in ("/auth/start", "/auth/logout"):
            self.assertEqual(self.client.post(path, headers={"Origin": "https://other.test"}).status_code, 403)

    def test_expired_email_link_leaves_invitation_available(self) -> None:
        accounts = self.client.app.state.accounts
        invitation = accounts.issue_invitation()
        with patch("auth.send_login_email") as mail, patch("auth_store.time.time", return_value=100):
            self.start("email", invite=invitation, email="player@example.org")
        with patch("auth_store.time.time", return_value=701):
            response = self.client.get(mail.call_args.args[1])
        self.assertEqual(response.headers["location"], "/login?status=expired")
        self.assertIsNone(accounts.find("email", "player@example.org"))
        accounts.register_verified_identity(invitation, "email", "player@example.org")
