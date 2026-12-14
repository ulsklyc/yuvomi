<!-- version: 2.100.0 -->
Administrators can now let the task list show who created each task: turn on "Show creator in task list" in the task settings, and the list names the creator next to each title, in the task's details and in a filter for one creator.

The app no longer crashes when a calendar or address book server closes a large response early. The image now runs on Node.js 24.24.0, whose HTTP client fixes this; it was reported on servers like Radicale, where opening Calendar or Tasks stopped Yuvomi.

Several smaller fixes: a reminders sync that cannot read its pending local changes now stops instead of undoing them, a document dialog closes when its item disappeared, and switching pages while one is still loading keeps the right address. Custom meal names in the week plan are now always shown as plain text.

This update does not change the database. No action is needed from you.

Full release notes are available at https://github.com/ulsklyc/yuvomi/releases/tag/v2.100.0
