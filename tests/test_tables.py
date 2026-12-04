from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from uuid import uuid4

from litestar.exceptions import WebSocketDisconnect
from litestar.testing import TestClient

from app import create_app
from auth import SESSION_COOKIE
from campaign_store import CampaignStore


class TableTest(TestCase):
    def test_roles_and_recovery(self):
        gm, player, other = uuid4(), uuid4(), uuid4()
        with TemporaryDirectory() as directory:
            store = CampaignStore(Path(directory))
            try:
                campaign = store.create("Лес", gm).id
                code = store.invite(campaign, gm)
                self.assertEqual(store.join(player, code), campaign)
                with self.assertRaises(ValueError):
                    store.join(other, code)
                with self.assertRaises(PermissionError):
                    store.board(campaign, other)
                place = {"kind": "place", "x": 1, "y": 1, "name": "Друид", "owner": str(player)}
                with self.assertRaises(PermissionError):
                    store.board(campaign, player, place)
                board = store.board(campaign, gm, place)
                token = next(iter(board["tokens"]))
                move = {"kind": "move", "id": token, "x": 4, "y": 2}
                store.board(campaign, player, move)
                with self.assertRaises(ValueError):
                    store.board(campaign, player, {**move, "y": -1})
                with self.assertRaises(PermissionError):
                    store.invite(campaign, player)
                store.board(campaign, gm, {"kind": "hide", "id": token})
                self.assertFalse(store.board(campaign, player)["tokens"])
                with self.assertRaises(PermissionError):
                    store.board(campaign, player, move)
                store.board(campaign, gm, {**place, "owner": str(gm)})
                self.assertTrue(store.memberships(player))
                self.assertFalse(store.memberships(other))
                npc = next(iter(store.board(campaign, player)["tokens"]))
                with self.assertRaises(PermissionError):
                    store.board(campaign, player, {**move, "id": npc})
                with self.assertRaises(PermissionError):
                    store.map_image(campaign, player, b"invalid")
                with self.assertRaises(PermissionError):
                    store.map_image(campaign, other)
            finally:
                store.close()
            reopened = CampaignStore(Path(directory))
            try:
                restored = reopened.board(campaign, gm)["tokens"][token]
                self.assertEqual((restored["x"], restored["y"], restored["hidden"]), (4, 2, True))
                self.assertEqual(reopened.board(campaign, player)["role"], "player")
            finally:
                reopened.close()

    def test_websocket_rechecks_session_and_origin(self):
        with TemporaryDirectory() as directory, TestClient(create_app(Path(directory))) as client:
            account = uuid4()
            state = client.app.state
            campaign = state.campaigns.create("Лес", account)
            session = state.auth.create("session", {"account_id": str(account), "provider": "email"}, 60)
            client.cookies.set(SESSION_COOKIE, session)
            url = f"/tables/{campaign.id}/live"
            with client.websocket_connect(url, headers={"origin": state.auth_origin}) as socket:
                self.assertEqual(socket.receive_json()["role"], "gm")
                state.auth.get("session", session, consume=True)
                socket.send_text("sync")
                with self.assertRaises(WebSocketDisconnect) as closed:
                    socket.receive()
                self.assertEqual(closed.exception.code, 1008)
            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect(url, headers={"origin": "https://example.org"}):
                    self.fail("Socket unexpectedly accepted")

    def test_assistant_requires_moderation_and_is_scoped_to_campaign(self):
        master, member = uuid4(), uuid4()
        with TemporaryDirectory() as directory:
            store = CampaignStore(Path(directory))
            try:
                first = store.create("Лес", master).id
                second = store.create("Башня", master).id
                store.join(member, store.invite(first, master))
                store.join(member, store.invite(second, master))
                with self.assertRaises(ValueError):
                    store.set_assistant(first, master, member, True)
                store.set_moderator(member, True)
                with self.assertRaises(PermissionError):
                    store.set_assistant(first, member, member, True)
                store.set_assistant(first, master, member, True)
                self.assertEqual(store.board(first, member)["role"], "assistant")
                self.assertEqual(store.board(second, member)["role"], "player")
                store.set_moderator(member, False)
                self.assertEqual(store.board(first, member)["role"], "player")
            finally:
                store.close()

    def test_scenes_isolate_grid_ink_and_animated_assets(self):
        from base64 import b64decode

        image = b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
        master, player, assistant = uuid4(), uuid4(), uuid4()
        with TemporaryDirectory() as directory:
            state = Path(directory)
            store = CampaignStore(state)
            try:
                campaign = store.create("Кампания", master).id
                for member in (player, assistant):
                    store.join(member, store.invite(campaign, master))
                store.set_moderator(assistant, True)
                store.set_assistant(campaign, master, assistant, True)
                team = store.update_scene(campaign, master, {"name": "Лес", "access": "team"})
                secret = store.update_scene(campaign, master, {"name": "Подвал", "access": "master"})
                self.assertEqual(set(store.board(campaign, player)["scenes"]), {"main"})
                self.assertEqual(set(store.board(campaign, assistant)["scenes"]), {"main", team})
                with self.assertRaises(PermissionError):
                    store.board(campaign, assistant, scene=secret)
                store.board(campaign, assistant, {"kind": "grid", "columns": 8, "rows": 8, "divisions": 4}, team)
                place = {"kind": "place", "name": "Огонь", "x": 1.37, "y": 2.68, "snap": True,
                         "size": 0.5, "sticker": True, "color": "#aaccbb"}
                board = store.board(campaign, assistant, place, team)
                token, piece = next(iter(board["tokens"].items()))
                self.assertEqual((piece["x"], piece["y"], piece["size"]), (1.25, 2.75, 0.5))
                store.board(campaign, assistant, {"kind": "move", "id": token, "x": 1.37, "y": 2.68}, team)
                draw = {"kind": "draw", "points": [[0.5, 1], [2, 3]], "color": "#abc123"}
                store.board(campaign, assistant, draw, team)
                store.board(campaign, assistant, draw, team)
                store.board(campaign, assistant, {"kind": "undo"}, team)
                store.map_image(campaign, assistant, image, team)
                store.map_image(campaign, assistant, image, team, token)
                with self.assertRaises(PermissionError):
                    store.map_image(campaign, player, scene=team, token=token)
                self.assertFalse(store.board(campaign, master)["tokens"])
                store.update_scene(campaign, master, {"id": team, "name": "Лес", "access": "all"})
                self.assertEqual(store.map_image(campaign, player, scene=team, token=token), image)
                store.board(campaign, master, {"kind": "hide", "id": token}, team)
                with self.assertRaises(PermissionError):
                    store.map_image(campaign, player, scene=team, token=token)
            finally:
                store.close()
            with TestClient(create_app(state)) as client:
                app_state = client.app.state
                session = app_state.auth.create("session", {"account_id": str(player), "provider": "email"}, 30)
                client.cookies.set(SESSION_COOKIE, session)
                url = f"/tables/{campaign}"
                response = client.get(f"{url}/map?scene={team}")
                self.assertEqual((response.status_code, response.headers["content-type"], response.content),
                                 (200, "image/gif", image))
                self.assertEqual(client.get(f"{url}/map?scene={secret}").status_code, 404)
                with client.websocket_connect(f"{url}/live?scene={team}", headers={"origin": app_state.auth_origin}) as ws:
                    board = ws.receive_json()
                    self.assertEqual(board["scene"], team)
                    self.assertEqual(len(board["strokes"]), 1)
                    self.assertFalse(board["tokens"])
                    app_state.campaigns.update_scene(campaign, master, {"id": team, "name": "Лес", "access": "team"})
                    ws.send_text("sync")
                    fallback = ws.receive_json()
                    self.assertEqual(fallback["scene"], "main")
                    self.assertNotIn(team, fallback["scenes"])

    def test_fog_redacts_map_pixels_and_token_media(self):
        from io import BytesIO
        from PIL import Image

        original = BytesIO()
        Image.new("RGB", (24, 16), "red").save(original, format="PNG")
        master, player = uuid4(), uuid4()
        with TemporaryDirectory() as directory:
            store = CampaignStore(Path(directory))
            try:
                campaign = store.create("Fog", master).id
                store.join(player, store.invite(campaign, master))
                board = store.board(campaign, master, {"kind":"place", "x":0, "y":0, "name":"Token"})
                token = next(iter(board["tokens"]))
                store.map_image(campaign, master, original.getvalue())
                store.map_image(campaign, master, original.getvalue(), token=token)
                hide = {"kind":"fog", "mode":"hide", "x":0, "y":0}
                with self.assertRaises(PermissionError):
                    store.board(campaign, player, hide)
                store.board(campaign, master, hide)
                self.assertNotIn(token, store.board(campaign, player)["tokens"])
                with self.assertRaises(PermissionError):
                    store.map_image(campaign, player, token=token)
                self.assertEqual(store.map_image(campaign, master), original.getvalue())
                with Image.open(BytesIO(store.map_image(campaign, player))) as image:
                    self.assertEqual(image.getpixel((0, 0)), (22, 20, 26, 255))
                    self.assertEqual(image.getpixel((1, 0)), (255, 0, 0, 255))
                store.board(campaign, master, {**hide, "mode":"reveal"})
                self.assertEqual(store.map_image(campaign, player), original.getvalue())
            finally:
                store.close()

    def test_lock_is_enforced_and_mutations_advance_revision(self):
        master, player = uuid4(), uuid4()
        with TemporaryDirectory() as directory:
            store = CampaignStore(Path(directory))
            try:
                campaign = store.create("Table", master).id
                store.join(player, store.invite(campaign, master))
                placed = store.board(campaign, master, {
                    "kind": "place", "name": "Knight", "owner": str(player), "x": 1, "y": 1,
                })
                token = next(iter(placed["tokens"]))
                lock = {"kind": "lock", "id": token}
                move = {"kind": "move", "id": token, "x": 2, "y": 2}
                with self.assertRaises(PermissionError):
                    store.board(campaign, player, lock)
                locked = store.board(campaign, master, lock)
                self.assertGreater(locked["revision"], placed["revision"])
                self.assertTrue(store.board(campaign, player)["tokens"][token]["locked"])
                for account in (master, player):
                    with self.assertRaises(ValueError):
                        store.board(campaign, account, move)
                self.assertEqual(store.board(campaign, master)["revision"], locked["revision"])
                store.board(campaign, master, lock)
                moved = store.board(campaign, player, move)
                self.assertEqual(moved["tokens"][token]["x"], 2)
                self.assertGreater(moved["revision"], locked["revision"])
            finally:
                store.close()

    def test_video_range_and_token_lock_use_authenticated_http_routes(self):
        master = uuid4()
        video = b"\x00\x00\x00\x18ftypisom" + b"\x00" * 12
        with TemporaryDirectory() as directory, TestClient(create_app(Path(directory))) as client:
            state = client.app.state
            campaign = state.campaigns.create("Table", master).id
            session = state.auth.create("session", {"account_id": str(master), "provider": "discord"}, 30)
            client.cookies.set(SESSION_COOKIE, session)
            headers = {"origin": state.auth_origin}
            url = f"/tables/{campaign}"
            placed = client.post(f"{url}/tokens", headers=headers,
                                 json={"kind": "place", "name": "Knight", "x": 1, "y": 1})
            token = next(iter(placed.json()["tokens"]))
            locked = client.post(f"{url}/tokens", headers=headers, json={"kind": "lock", "id": token})
            self.assertTrue(locked.json()["tokens"][token]["locked"])
            uploaded = client.post(f"{url}/map?token={token}", headers=headers, content=video)
            self.assertLess(uploaded.status_code, 300)
            streamed = client.get(f"{url}/map?token={token}", headers={"range": "bytes=0-7"})
            self.assertEqual(streamed.status_code, 206)
            self.assertEqual(streamed.headers["content-type"], "video/mp4")
            self.assertEqual(streamed.content, video[:8])

    def test_character_sheet_creation_editing_and_membership(self):
        master, player, other = uuid4(), uuid4(), uuid4()
        with TemporaryDirectory() as directory, TestClient(create_app(Path(directory))) as client:
            state = client.app.state
            campaign = state.campaigns.create("Table", master).id
            for account in (player, other):
                state.campaigns.join(account, state.campaigns.invite(campaign, master))
            path = f"/tables/{campaign}/characters"

            def sign_in(account):
                session = state.auth.create("session", {"account_id": str(account), "provider": "discord"}, 60)
                client.cookies.set(SESSION_COOKIE, session)

            sign_in(player)
            page = client.get(path + "/new")
            self.assertIn("Максимум HP", page.text)
            headers = {"origin": state.auth_origin}
            response = client.post(path + "/new", data={"name": "Мира", "max_hp": "12", "hp": "8"},
                                   headers=headers, follow_redirects=False)
            self.assertEqual(response.status_code, 303)
            sheet = response.headers["location"]
            self.assertIn('name="hp" min="0" max="9999" value="8"', client.get(sheet).text)
            sign_in(other)
            self.assertEqual(client.get(sheet).status_code, 404)
            self.assertNotIn("Мира", client.get(path).text)
            sign_in(master)
            standalone = client.get(path)
            self.assertIn("Мира", standalone.text)
            self.assertIn("К столу", standalone.text)
            fragment = client.get(path + "?fragment=1")
            self.assertNotIn("К столу", fragment.text)
            self.assertNotIn("<h1>Персонажи</h1>", fragment.text)
            self.assertIn(f'href="{sheet}?fragment=1"', fragment.text)
            self.assertIn('class="character-roster-create"', fragment.text)
            self.assertIn("1 ур.", fragment.text)
            self.assertIn("Лист игрока", fragment.text)
            self.assertEqual(client.get(sheet).text.count('class="ability-icon"'), 6)
            hp_save = client.post(sheet + "?autosave=1&fields=hp",
                                  data={"name": "Мира", "hp": "7", "max_hp": "12"}, headers=headers)
            self.assertEqual(hp_save.status_code, 200)
            self.assertEqual(hp_save.json(), {"name": "Мира"})
            name_save = client.post(sheet + "?autosave=1&fields=name",
                                    data={"name": "Мирра", "hp": "8", "max_hp": "12"}, headers=headers)
            self.assertEqual(name_save.status_code, 200)
            self.assertIn('name="hp" min="0" max="9999" value="7"', client.get(sheet).text)
            self.assertEqual(state.campaigns.characters(campaign, player)[0]["name"], "Мирра")

            self.assertEqual(client.post(sheet, data={"name": "Мира", "max_hp": "12", "hp": "13"},
                                         headers=headers).status_code, 400)

    def test_html_uses_versioned_ui_assets(self):
        import re

        with TemporaryDirectory() as directory, TestClient(create_app(Path(directory))) as client:
            home = client.get("/")
            self.assertEqual(home.headers["cache-control"], "no-store")
            match = re.search(r'"/ui/[a-f0-9]{16}/salt-dice\.css"', home.text)
            self.assertIsNotNone(match)
            css = client.get(match.group().strip('"'))
            self.assertEqual(css.status_code, 200)
            self.assertIn("immutable", css.headers["cache-control"])
            invalid = client.get("/ui/invalid/salt-dice.css")
            self.assertEqual(invalid.status_code, 404)
            self.assertEqual(invalid.headers["cache-control"], "no-store")

    def test_workspace_storage_is_private_to_account_and_campaign(self):
        master, player, outsider = uuid4(), uuid4(), uuid4()
        layout = {"windows": {}, "camera": {"scale": 1}, "notes": {"notes": [{"body": "Private"}]}}
        with TemporaryDirectory() as directory, TestClient(create_app(Path(directory))) as client:
            state = client.app.state
            campaign = state.campaigns.create("Table", master).id
            state.campaigns.join(player, state.campaigns.invite(campaign, master))
            second = state.campaigns.create("Second", master).id
            path = f"/tables/{campaign}/workspace"
            for account in (master, player, outsider):
                session = state.auth.create("session", {"account_id": str(account), "provider": "discord"}, 30)
                client.cookies.set(SESSION_COOKIE, session)
                if account == master:
                    saved = client.post(path, json=layout, headers={"origin": state.auth_origin})
                    self.assertEqual(saved.status_code, 201)
                    self.assertEqual(client.get(path).json()["layout"], layout)
                    self.assertIsNone(client.get(f"/tables/{second}/workspace").json()["layout"])
                elif account == player:
                    self.assertIsNone(client.get(path).json()["layout"])
                else:
                    self.assertEqual(client.get(path).status_code, 404)
