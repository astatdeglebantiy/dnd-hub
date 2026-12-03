from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from accounts import INVITATION_TTL, AccountExists, AccountStore, InvalidInvitation


class AccountStoreTest(TestCase):
    def setUp(self) -> None:
        directory = self.enterContext(TemporaryDirectory())
        self.path = Path(directory)
        self.store = AccountStore(self.path)
        self.addCleanup(self.store.close)

    def test_invitation_is_single_use_after_reopen(self) -> None:
        code = self.store.issue_invitation()
        account = self.store.register_verified_identity(code, "discord", "42")
        self.store.close()
        reopened = AccountStore(self.path)
        self.addCleanup(reopened.close)

        self.assertEqual(reopened.find("discord", "42"), account)
        with self.assertRaises(InvalidInvitation):
            reopened.register_verified_identity(code, "google", "42")
        self.assertIsNone(reopened.find("google", "42"))

    def test_expired_and_unknown_codes_are_rejected(self) -> None:
        with patch("accounts.time.time", return_value=100):
            code = self.store.issue_invitation()
        with patch("accounts.time.time", return_value=100 + INVITATION_TTL):
            with self.assertRaises(InvalidInvitation):
                self.store.register_verified_identity(code, "email", "test@example.org")
        with self.assertRaises(InvalidInvitation):
            self.store.register_verified_identity("unknown", "discord", "5")

    def test_disabled_provider_does_not_consume_an_invitation(self) -> None:
        code = self.store.issue_invitation()
        with self.assertRaisesRegex(ValueError, "valid provider"):
            self.store.register_verified_identity(code, "github", "42")  # type: ignore[arg-type]

        account = self.store.register_verified_identity(code, "discord", "42")
        self.assertEqual(self.store.find("discord", "42"), account)

    def test_existing_account_does_not_consume_a_second_invitation(self) -> None:
        code = self.store.issue_invitation()
        self.store.register_verified_identity(code, "discord", "42")
        second_code = self.store.issue_invitation()
        with self.assertRaises(AccountExists):
            self.store.register_verified_identity(second_code, "discord", "42")

        account = self.store.register_verified_identity(second_code, "google", "42")
        self.assertEqual(account.provider, "google")

    def test_only_one_concurrent_registration_uses_the_code(self) -> None:
        code = self.store.issue_invitation()

        def register(subject: str) -> bool:
            try:
                self.store.register_verified_identity(code, "discord", subject)
            except InvalidInvitation:
                return False
            return True

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(register, ("41", "42")))
        self.assertEqual(results.count(True), 1)
