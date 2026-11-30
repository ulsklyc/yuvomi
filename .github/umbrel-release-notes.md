<!-- version: 2.97.0 -->
You can now sign in with passkeys. Add one under Settings > Account and sign in with your phone, computer or security key, without an external identity provider. If two-factor authentication is on, Yuvomi still asks for a code. Changing your password removes your passkeys, and removing a passkey signs out your other devices. Passkeys need Yuvomi on a trusted HTTPS address.

Yuvomi can also use Home Assistant for sign-in. Once its address is configured (HOMEASSISTANT_URL), the sign-in page offers "Sign in with Home Assistant"; nothing needs to be registered in Home Assistant. Home Assistant sends no email address, so an administrator links existing members to their Home Assistant user in the member dialog. New accounts always start as members.

Several fixes: a document larger than 1 MB uploads behind a reverse proxy with the example configuration, and a rejected upload now says that it was too large. Deleting many contacts at once or importing a large vCard file no longer runs into "Too many requests". Editing a contact shows the birthday from its linked Birthdays entry. A Mealie recipe sync keeps ingredient notes, linked recipe names and step headings; mirrored recipes are fetched again once. A failed database restore no longer shows the raw error text.

This update changes the database once on start. No action is needed from you.

Full release notes are available at https://github.com/ulsklyc/yuvomi/releases/tag/v2.97.0
