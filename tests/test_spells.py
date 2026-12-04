from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from uuid import uuid4

from litestar.testing import TestClient

from app import create_app
from auth import SESSION_COOKIE
from spell_catalog import STARTER_SPELLS


class SpellCatalogTest(TestCase):
    def test_import_permissions_and_character_selection(self):
        with TemporaryDirectory() as directory:
            data_dir = Path(directory)
            master, player, outsider = uuid4(), uuid4(), uuid4()
            first = {"id": "campfire-spark", "name": "Искра", "level": 0, "classes": ["Бард"]}
            second = {"id": "night-signal", "name": "Сигнал", "level": 1}

            with TestClient(create_app(data_dir)) as client:
                state = client.app.state
                campaign = state.campaigns.create("Лес", master).id
                other = state.campaigns.create("Башня", master).id
                state.campaigns.join(player, state.campaigns.invite(campaign, master))
                origin = {"origin": state.auth_origin}
                url = f"/tables/{campaign}/spells"
                catalog = {"version": 1, "spells": [first, second]}
                sessions = {user: state.auth.create("session", {"account_id": str(user)}, 60)
                            for user in (master, player, outsider)}
                client.cookies.set(SESSION_COOKIE, sessions[outsider])
                self.assertEqual(client.get(url).status_code, 404)
                client.cookies.set(SESSION_COOKIE, sessions[player])
                self.assertEqual(client.post(url, json=catalog, headers=origin).status_code, 403)
                client.cookies.set(SESSION_COOKIE, sessions[master])
                self.assertEqual(client.post(url, json=catalog).status_code, 403)
                self.assertEqual(client.post(url, json=catalog, headers=origin).status_code, 200)
                updated = {"version": 1, "spells": [{**first, "name": "Искра у костра"}]}
                self.assertEqual(client.post(url, json=updated, headers=origin).status_code, 200)
                duplicate = {"version": 1, "spells": [first, first]}
                self.assertEqual(client.post(url, json=duplicate, headers=origin).status_code, 400)
                other_catalog = client.get(f"/tables/{other}/spells").json()["spells"]
                self.assertCountEqual((item["id"] for item in other_catalog), STARTER_SPELLS)
                self.assertEqual(len(other_catalog), 12)
                self.assertTrue(all(item["license"] == "CC BY 4.0" and
                                    "Wizards of the Coast LLC" in item["attribution"]
                                    for item in other_catalog))
                collision = {"version": 1, "spells": [{**first, "id": "srd51-shield"}]}
                self.assertEqual(client.post(url, json=collision, headers=origin).status_code, 400)

                client.cookies.set(SESSION_COOKIE, sessions[player])
                public_catalog = client.get(url).json()
                self.assertFalse(public_catalog["can_import"])
                catalog_by_id = {item["id"]: item for item in public_catalog["spells"]}
                self.assertEqual(catalog_by_id["campfire-spark"]["name"], "Искра у костра")
                self.assertEqual(catalog_by_id["night-signal"]["name"], "Сигнал")
                self.assertEqual(catalog_by_id["srd51-shield"]["name"], "Щит")
                new = f"/tables/{campaign}/characters/new?fragment=1"
                form = {"name": "Бард", "prepared_spells": '["campfire-spark", "srd51-shield"]', "spells": "Мои заметки"}
                invalid = {**form, "prepared_spells": '["missing"]'}
                self.assertEqual(client.post(new, data=invalid, headers=origin).status_code, 400)
                saved = client.post(new, data=form, headers=origin)
                self.assertEqual(saved.status_code, 200)
                self.assertIn('value="[&quot;campfire-spark&quot;, &quot;srd51-shield&quot;]"', saved.text)
                sheet = str(saved.url)

            with TestClient(create_app(data_dir)) as client:
                client.cookies.set(SESSION_COOKIE, sessions[player])
                self.assertEqual(len(client.get(url).json()["spells"]), 14)
                reopened = client.get(sheet)
                self.assertIn('value="[&quot;campfire-spark&quot;, &quot;srd51-shield&quot;]"', reopened.text)
                self.assertIn("Мои заметки", reopened.text)
