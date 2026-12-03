from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from litestar.testing import TestClient

from app import create_app


class AppTest(TestCase):
    def test_home_serves_page_and_assets(self) -> None:
        with TemporaryDirectory() as directory:
            with TestClient(create_app(Path(directory))) as client:
                home = client.get("/")
                style = client.get("/assets/salt-dice.css")
                image = client.get("/assets/campfire.webp")

        self.assertEqual(home.status_code, 200)
        self.assertIn("text/html", home.headers["content-type"])
        self.assertIn("<title>Salt Dice</title>", home.text)
        self.assertEqual(style.status_code, 200)
        self.assertIn("text/css", style.headers["content-type"])
        self.assertEqual(image.status_code, 200)
        self.assertEqual(image.headers["content-type"], "image/webp")

    def test_health(self) -> None:
        with TemporaryDirectory() as directory:
            with TestClient(create_app(Path(directory))) as client:
                response = client.get("/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

    def test_campaign_survives_restart(self) -> None:
        with TemporaryDirectory() as directory:
            data_dir = Path(directory)
            with TestClient(create_app(data_dir)) as first_client:
                campaign = first_client.app.state.campaigns.create("Кампанія")

            with TestClient(create_app(data_dir)) as second_client:
                restored = second_client.app.state.campaigns.get(campaign.id)

        self.assertEqual(restored, campaign)
        self.assertEqual(campaign.ruleset, "dnd-5e-2014")
