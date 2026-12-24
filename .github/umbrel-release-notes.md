<!-- version: 2.101.1 -->
This update tightens what API tokens can do, so installing it soon is worthwhile if you use them. A token limited to certain modules no longer reaches the settings that only administrators may change, and it no longer shows the private addresses of calendar feeds. If an integration uses such a token for one of these settings, for example to start a calendar sync, give it a token without limits.

If you gave a limited token to someone else, or no longer trust the service that used it, revoke it and create new links for your calendar feeds. The full release notes list what else to check.

In the budget, a confirmed payment of a recurring series is no longer doubled or lost, and a series you end and start again goes on where it stopped. A payment you had moved before this update can still appear once more as open on its old day; delete it there and it stays away.

The email settings no longer show an empty form when they cannot be read, the contact of a former household member can be removed, and a sync that cannot read what is still waiting to be sent stops instead of bringing deleted entries back. The calendar opens faster with long series that end after a number of repetitions.

The database is updated automatically on the first start. Before you update, create a backup in Settings under Household, Backup and restore.

Full release notes are available at https://github.com/ulsklyc/yuvomi/releases/tag/v2.101.1
