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
