/**
 * Module: OpenAPI component schemas (composition)
 * Purpose: the `components.schemas` of the document. Each module keeps its
 *          schemas in server/openapi/schemas/<module>.ts; this file only
 *          puts them together, in document order (test:openapi-fingerprint
 *          holds the order and every schema byte for byte). A new schema goes
 *          into its module file, a block several modules share into
 *          schemas/shared.ts, a field shape several modules use into
 *          schemas/helpers.ts.
 */
import { calendarSchemas } from './schemas/calendar.ts';
import { sharedSchemas } from './schemas/shared.ts';
import { notesSchemas } from './schemas/notes.ts';
import { birthdaysSchemas } from './schemas/birthdays.ts';
import { quicklinksSchemas } from './schemas/quicklinks.ts';
import { remindersSchemas } from './schemas/reminders.ts';
import { permissionsSchemas } from './schemas/permissions.ts';
import { notificationsSchemas } from './schemas/notifications.ts';
import { documentsSchemas } from './schemas/documents.ts';
import { tasksSchemas } from './schemas/tasks.ts';
import { preferencesSchemas } from './schemas/preferences.ts';
import { pushSchemas } from './schemas/push.ts';
import { coreSchemas } from './schemas/core.ts';
import { shoppingSchemas } from './schemas/shopping.ts';
import { familySchemas } from './schemas/family.ts';
import { screensaverSchemas } from './schemas/screensaver.ts';
import { authSchemas } from './schemas/auth.ts';
import { backupSchemas } from './schemas/backup.ts';
import { dashboardSchemas } from './schemas/dashboard.ts';
import { modulesSchemas } from './schemas/modules.ts';
import { availabilitySchemas } from './schemas/availability.ts';
import { wasteSchemas } from './schemas/waste.ts';
import { wasteInputSchemas } from './waste-inputs.js';
import { contactsSchemas } from './schemas/contacts.ts';
import { pantrySchemas } from './schemas/pantry.ts';

export const schemas = {
  ...calendarSchemas,
  ...sharedSchemas,
  ...notesSchemas,
  ...birthdaysSchemas,
  ...quicklinksSchemas,
  ...remindersSchemas,
  ...permissionsSchemas,
  ...notificationsSchemas,
  ...documentsSchemas,
  ...tasksSchemas,
  ...preferencesSchemas,
  ...pushSchemas,
  ...coreSchemas,
  ...shoppingSchemas,
  ...familySchemas,
  ...screensaverSchemas,
  ...authSchemas,
  ...backupSchemas,
  ...dashboardSchemas,
  ...modulesSchemas,
  ...availabilitySchemas,
  ...wasteSchemas,
  // Die Anfrage-Schemata der Abfuhr (#2810) stehen in waste-inputs.js.
  ...wasteInputSchemas(),
  ...contactsSchemas,
  ...pantrySchemas,
};
