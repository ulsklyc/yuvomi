/**
 * Modul: Fehler -> Satz
 * Zweck: der Satz, den die App fuer einen Fehler zeigt - errorSentence fuer die
 *        Seiten, loadErrorSentence fuer Ladefehler, unhandledErrorSentence fuer
 *        Fehlerbildschirm und unbehandelte Rejection. Aus dem Router hierher
 *        gezogen (#1640), damit die Zuordnung ohne Browser pruefbar ist:
 *        test/test-friendly-error.js.
 * Abhaengigkeiten: i18n.js
 */
import { t } from '/i18n.js';

// Die Schluessel sind Gruende (string); nachgeschlagen wird aber mit dem Grund einer
// Antwort, der fehlen oder etwas anderes sein kann. get/has nehmen jeden Wert an - ein
// Map-Lookup mit einem fremden Wert findet nichts, mehr passiert nicht.
type ReasonMap<V> = Map<string, V> & { get(reason: unknown): V | undefined; has(reason: unknown): boolean };
type ReasonSet = Set<string> & { has(reason: unknown): boolean };

type ErrorLike = {
  status?: number;
  response?: { status?: number } | null;
  data?: {
    reason?: string;
    error?: string;
    detail?: string;
    params?: unknown;
  } | null;
  name?: string;
  message?: string;
};

/**
 * Grund einer Absage (403, `reason` im Rumpf) -> Schluessel ihres Satzes.
 *
 * EINE Liste fuer beide Stellen: api.js uebersetzt damit `message` und
 * `data.error`, errorSentence sagt denselben Satz. Eine Map, damit ein
 * Grund wie `__proto__` nichts findet.
 *
 * Hier steht nur, was fuer JEDE Seite dasselbe heisst. Gruende, die eine Seite
 * selbst liest (Kalender-Anhang, Ordner loeschen, Anmeldung), und solche ohne
 * eigenen Satz fuehrt test:api als Liste - ein neuer `reason` am Server muss
 * sich dort einordnen.
 */
export const REFUSAL_MESSAGES: ReasonMap<string> = new Map<string, string>([
  ['passkey_failed', 'passkeys.failed'],
  ['passkey_reauth_required', 'passkeys.reauthenticate'],
  ['passkey_policy', 'passkeys.policy'],
  ['module_access_denied', 'common.errorModuleNoAccess'],
  ['module_read_only', 'settings.permReadOnlyBanner'],
  ['task_locked', 'tasks.errorLocked'],
  ['note_locked', 'notes.errorLocked'],
  ['recipe_mirrored', 'recipes.errorMirrored'],
  // api.js holt bei einer 403 auf einen Schreibzugriff einmal ein frisches
  // Token und wiederholt. Diesen Satz sieht also nur, wem das nicht half.
  ['csrf_invalid', 'common.errorFormExpired'],
  ['contact_email_protected', 'contacts.emailLockedHint'],
  // Bezahlen ohne das Recht, Betraege der Haushaltshilfe zu sehen (R20).
  ['amounts_hidden', 'housekeeping.errorAmountsHidden'],
  // Fremdes aendern ohne `*_edit_others` (R23, D5) - Kalender, Notizen, Inventar.
  ['not_owner', 'common.errorNotOwner'],
  // Kategorie oder Ort loeschen, in dem Gegenstaende anderer liegen.
  ['inventory_holds_items_of_others', 'inventory.errorHoldsItemsOfOthers'],
  // Die Handordnung der Aufgaben ohne `tasks_reorder_family` (R23, D15).
  ['reorder_not_allowed', 'tasks.errorReorderNotAllowed'],
  // Die eine Absage jedes Admin-Gates (Phase 2, C2): derselbe Satz wie ohne Grund.
  ['admin_required', 'common.errorNoPermission'],
  // #1669: hinter diesen steht nur "das darfst du nicht" - die Oberflaeche bietet
  // die Handlung nicht an, der Servertext waere der einzige englische Satz.
  ['not_authorized', 'common.errorNoPermission'],
  ['family_member_contact', 'common.errorNoPermission'],
  ['rewards_reopen_not_allowed', 'common.errorNoPermission'],
  ['FASTING_CAPABILITY_REQUIRED', 'common.errorNoPermission'],
  ['FASTING_SUBJECT_FORBIDDEN', 'common.errorNoPermission'],
  ['FASTING_ACK_FORBIDDEN', 'common.errorNoPermission'],
  ['FASTING_SETTINGS_FORBIDDEN', 'common.errorNoPermission'],
  // Das Recht fehlt in einem beteiligten Modul; welches, sagt nur der Servertext (#1669).
  ['cross_module_access', 'common.errorCrossModuleAccess'],
]);

/**
 * Fall, den der Server benennt (`reason` an einer 400/404/409) -> Schluessel
 * seines Satzes (#1909). Die Fortsetzung von REFUSAL_MESSAGES ueber die 403
 * hinaus: der Server nennt den Fall, die App besitzt den Satz.
 *
 * Hier steht, was ein NUTZER erreichen kann (die Liste wurde inzwischen
 * geloescht, den Laden gibt es schon). Eine Validierung, die nur ein Aufrufer
 * der API ausloest, bekommt keinen Eintrag - sie faellt auf den allgemeinen
 * Satz. Die Gruende tragen ihr Modul im Namen, weil die Liste fuer alle Seiten
 * gilt. Eine Map, damit ein Grund wie `__proto__` nichts findet.
 */
export const CASE_MESSAGES: ReasonMap<string> = new Map<string, string>([
  ['shopping_list_not_found', 'shopping.errorListGone'],
  ['shopping_item_not_found', 'shopping.errorItemGone'],
  ['shopping_store_not_found', 'shopping.errorStoreGone'],
  // Ein Kuechenweg zur Liste, dessen Rueckgaengig nicht in eine Anfrage passt
  // (#2810, Folge 5b, server/services/kitchen-handover.js). Die Grenze traegt
  // ihre Zahl (CASE_PARAMS).
  ['kitchen_transfer_too_large', 'kitchen.errorTransferTooLarge'],
  ['shopping_store_exists', 'shopping.errorStoreExists'],
  ['shopping_category_not_found', 'shopping.errorCategoryGone'],
  // Dieselben Gruende liest der Kategorie-Manager selbst (mit Zaehler, wo es
  // einen gibt); hier stehen die beiden ohne Zaehler, fuer jede andere Stelle.
  ['category_exists', 'category.errorExists'],
  ['category_last', 'category.errorLast'],
  // Abfuhr (#1909). Die acht "gibt es nicht mehr" stehen auch in GONE_REASONS.
  // `waste_occurrence_not_found`: der Termin wurde inzwischen geaendert, die
  // Abholung, die verschoben oder ausgesetzt werden sollte, steht nicht mehr
  // im Plan. `waste_override_not_found` sieht nur, wer ihn anders als ueber
  // "Zuruecksetzen" erreicht - dort ist er ein Erfolg (isAlreadyDeleted).
  ['waste_type_not_found', 'waste.errorTypeGone'],
  // Nicht die Abfallart, um die es geht, sondern die im Formular GEWAEHLTE
  // fehlt (Termin, Abholung, Zuordnung, Import): ein eigener Grund, damit
  // `waste_type_not_found` nur eines heisst. Die Seite haelt den Dialog dann
  // offen und frischt die Auswahl auf, statt ihn zu schliessen.
  ['waste_selected_type_not_found', 'waste.errorSelectedTypeGone'],
  ['waste_schedule_not_found', 'waste.errorScheduleGone'],
  ['waste_pickup_not_found', 'waste.errorPickupGone'],
  ['waste_source_not_found', 'waste.errorSourceGone'],
  ['waste_mapping_not_found', 'waste.errorMappingGone'],
  ['waste_override_not_found', 'waste.errorOverrideGone'],
  ['waste_occurrence_not_found', 'waste.errorOccurrenceGone'],
  ['waste_type_in_use', 'waste.typeDeleteRefused'],
  ['waste_pickup_exists', 'waste.pickupDuplicateError'],
  // Eingaben, die der Termin-Dialog durchlaesst und erst der Server prueft.
  ['waste_schedule_anchor_date_invalid', 'waste.errorScheduleAnchorRequired'],
  ['waste_schedule_ends_before_anchor', 'waste.errorScheduleEndsBeforeStart'],
  ['waste_schedule_weekdays_required', 'waste.errorScheduleWeekdaysRequired'],
  ['waste_schedule_interval_invalid', 'waste.errorScheduleInterval'],
  ['waste_schedule_month_day_invalid', 'waste.errorScheduleMonthDay'],
  ['waste_schedule_anchor_not_month_day', 'waste.errorScheduleAnchorNotMonthDay'],
  ['waste_schedule_anchor_not_last_day', 'waste.errorScheduleAnchorNotLastDay'],
  ['waste_schedule_anchor_not_ordinal_weekday', 'waste.errorScheduleAnchorNotWeekday'],
  ['waste_pickup_date_invalid', 'waste.errorDateRequired'],
  ['waste_override_date_invalid', 'waste.errorDateRequired'],
  ['waste_override_same_date', 'waste.errorOverrideSameDate'],
  ['waste_reminder_offset_invalid', 'waste.errorReminderOffset'],
  ['waste_reminder_time_invalid', 'waste.errorReminderTime'],
  // Import einer Datei oder einer Adresse. Die Grenzen tragen ihre Zahl als
  // Parameter (CASE_PARAMS). Die drei ohne Praefix sind aelter als die Regel
  // (#1795) und Teil der zugesagten API - sie bleiben, wie sie heissen.
  ['waste_import_empty_file', 'waste.errorImportEmpty'],
  ['waste_import_file_too_large', 'waste.errorImportTooLarge'],
  ['waste_import_event_cap_exceeded', 'waste.errorImportTooManyEvents'],
  ['waste_import_instance_cap_exceeded', 'waste.errorImportTooManyPickups'],
  ['waste_import_label_cap_exceeded', 'waste.errorImportTooManyLabels'],
  // #1938: eine Datei ohne einen einzigen Kalendereintrag ist kein Kalender.
  ['waste_import_no_events', 'waste.errorImportNoEvents'],
  ['preview_changed', 'waste.importPreviewChangedError'],
  ['source_changed', 'waste.importSourceChangedError'],
  ['waste_profile_invalid', 'waste.mappingProfileInvalidFile'],
  ['waste_profile_changed', 'waste.errorProfileChanged'],
  // Quelle mit Adresse: Eingaben des Dialogs, der Handabruf, und je Klasse
  // eines gescheiterten Abrufs EIN Grund (server/services/waste-url-source.js).
  ['waste_source_url_invalid', 'waste.errorSourceUrlInvalid'],
  ['waste_source_url_not_https', 'waste.errorSourceUrlNotHttps'],
  ['waste_source_interval_invalid', 'waste.errorSourceInterval'],
  ['waste_source_not_url', 'waste.errorSourceNotUrl'],
  ['refresh_in_progress', 'waste.errorSourceRefreshRunning'],
  ['waste_source_fetch_http_status', 'waste.errorSourceFetchStatus'],
  ['waste_source_fetch_too_large', 'waste.errorSourceFetchTooLarge'],
  ['waste_source_fetch_blocked', 'waste.errorSourceFetchBlocked'],
  ['waste_source_fetch_unreachable', 'waste.errorSourceFetchUnreachable'],
  // #1938: die Adresse hat geantwortet, aber ohne einen Kalendereintrag. Die
  // bisherigen Abholungen bleiben, der Satz sagt das.
  ['waste_source_fetch_no_events', 'waste.errorSourceFetchNoEvents'],
  // Gesundheit (#1909). Die "gibt es nicht mehr" stehen auch in GONE_REASONS.
  // Der Server sagt 404 auch, wenn die Betreuung fuer diese Person inzwischen
  // entzogen wurde; die Seite laedt dann nach und zeigt den Eintrag nur noch
  // lesend. Unterschieden wird das bewusst nicht (dieselbe Antwort wie fuer
  // einen fremden privaten Eintrag).
  ['health_vital_not_found', 'health.errorVitalGone'],
  // Harte Grenzen der Vitalwerte (Critique R19, server/routes/health/vital-limits.js).
  // Das Formular prueft dieselben vorher; diese Saetze sieht, wer per Import
  // oder einem aelteren Tab an ihm vorbei schreibt.
  ['health_vital_out_of_range', 'health.errorVitalImpossible'],
  ['health_vital_bp_order', 'health.errorVitalBpOrder'],
  // #2375: eine Einheit, die niemand umrechnen kann. Der Dialog bietet sie nicht
  // an, den Satz sieht also, wer an ihm vorbei schreibt.
  ['health_vital_unit_invalid', 'health.errorVitalUnit'],
  ['health_medication_not_found', 'health.errorMedicationGone'],
  ['health_schedule_not_found', 'health.errorScheduleGone'],
  ['health_dose_not_found', 'health.errorDoseGone'],
  ['health_lab_report_not_found', 'health.errorLabReportGone'],
  ['health_lab_result_not_found', 'health.errorLabResultGone'],
  ['health_activity_not_found', 'health.errorActivityGone'],
  ['health_prevention_type_not_found', 'health.errorPreventionTypeGone'],
  // Die im Vorsorge-Dialog GEWAEHLTE Art fehlt: der Dialog bleibt offen und
  // frischt die Auswahl auf (wie `waste_selected_type_not_found`).
  ['health_prevention_selected_type_not_found', 'health.errorSelectedPreventionTypeGone'],
  ['health_prevention_record_not_found', 'health.errorPreventionRecordGone'],
  ['health_nutrition_entry_not_found', 'health.errorNutritionEntryGone'],
  ['health_nutrition_recipe_no_servings', 'recipes.logNeedsServings'],
  ['health_cycle_period_not_found', 'health.errorPeriodGone'],
  ['health_cycle_log_not_found', 'health.errorCycleDayGone'],
  // Import der Perioden-Historie: was eine eingefuegte oder gewaehlte Datei
  // erreicht. Die Zeilenfehler zeigt der Dialog selbst als Liste.
  ['health_cycle_import_too_large', 'health.errorCycleImportTooLarge'],
  ['health_cycle_import_no_rows', 'health.errorCycleImportNoRows'],
  ['health_cycle_import_too_many_rows', 'health.errorCycleImportTooManyRows'],
  // Dokumente (#1909). Die "gibt es nicht mehr" stehen auch in GONE_REASONS.
  // Die 404 eines Dokuments heisst auch "fuer dich nicht mehr sichtbar" (die
  // Sichtbarkeit wurde geaendert); der Satz sagt deshalb "nicht mehr
  // verfuegbar", und ein Loeschen mit diesem Grund ist kein Erfolg.
  ['documents_folder_not_found', 'documents.errorFolderGone'],
  // Nicht der Ordner, um den es geht, sondern der im Dialog oder in der
  // Auswahl GEWAEHLTE (Elternordner, Zielordner): der Dialog bleibt offen und
  // bietet die aktuellen Ordner an.
  ['documents_selected_folder_not_found', 'documents.errorSelectedFolderGone'],
  ['documents_folder_exists', 'documents.errorFolderExists'],
  ['documents_folder_too_deep', 'documents.errorFolderTooDeep'],
  // Aelter als die Regel und schon Teil der API: der Loeschdialog liest ihn
  // selbst (utils/document-folder-delete.ts), Anlegen, Umbenennen und
  // Verschieben eines Ordners im selben Zweig erreichen ihn hier.
  ['FOLDER_DELETE_IN_PROGRESS', 'documents.folderDeleteInProgressToast'],
  ['documents_document_not_found', 'documents.errorDocumentGone'],
  ['documents_file_type_not_allowed', 'documents.errorFileTypeNotAllowed'],
  ['documents_file_content_mismatch', 'documents.errorFileContentMismatch'],
  ['documents_file_empty', 'documents.errorFileEmpty'],
  ['documents_storage_failed', 'documents.errorStorageFailed'],
  // Ein DMS verknuepfen oder dorthin senden (server/routes/dms.js).
  ['dms_account_not_found', 'documents.errorDmsAccountGone'],
  ['dms_document_not_found', 'documents.errorDmsDocumentGone'],
  ['dms_document_already_linked', 'documents.errorDmsAlreadyLinked'],
  ['dms_document_already_stored', 'documents.errorDmsAlreadyStored'],
  ['dms_unreachable', 'documents.dmsSearchError'],
  // Rezepte (#1909). Alle drei stehen auch in GONE_REASONS. Rezepte haben
  // keine Sichtbarkeit: die 404 heisst "geloescht" - von einem anderen
  // Haushaltsmitglied oder vom Abgleich mit einer Rezeptquelle. Ein Loeschen
  // mit diesem Grund ist deshalb ein Erfolg (isAlreadyDeleted).
  ['recipes_recipe_not_found', 'recipes.errorRecipeGone'],
  // Das Rezept steht, aber die Zutat nicht mehr darin (geaendert, oder der
  // Abgleich hat die Zutaten ersetzt).
  ['recipes_ingredient_not_found', 'recipes.errorIngredientGone'],
  // Die im Zuordnungs-Dialog GEWAEHLTE Vorratszeile fehlt: der Dialog bleibt
  // offen und bietet den aktuellen Vorrat an.
  ['recipes_selected_pantry_item_not_found', 'recipes.errorSelectedPantryItemGone'],
  // Die Uebernahme mit umgerechneten Mengen nannte Zutaten, die das Rezept so
  // nicht mehr hat (gespeichert oder abgeglichen seit dem Laden). KEIN "gibt es
  // nicht mehr": das Rezept steht, die Seite zeigt den Stand aus der Antwort.
  ['recipes_ingredients_changed', 'recipes.errorIngredientsChanged'],
  // Import eines Rezepts von einer Webseite (#1890).
  ['recipes_import_url_invalid', 'recipes.importErrorInvalidUrl'],
  ['recipes_import_blocked', 'recipes.importErrorBlocked'],
  ['recipes_import_no_recipe', 'recipes.importErrorNoRecipe'],
  ['recipes_import_not_html', 'recipes.importErrorNotHtml'],
  ['recipes_import_too_large', 'recipes.importErrorTooLarge'],
  ['recipes_import_http_status', 'recipes.importErrorHttpStatus'],
  ['recipes_import_timeout', 'recipes.importErrorTimeout'],
  ['recipes_import_unreachable', 'recipes.importErrorUnreachable'],
  // Eine Mahlzeit aus einem Rezept, das es nicht mehr gibt (server/routes/meals.js).
  ['meals_selected_recipe_not_found', 'recipes.errorRecipeGone'],
  ['meals_series_day_taken', 'meals.errorSeriesDayTaken'],
  // Abos (#1909). Die "gibt es nicht mehr" stehen auch in GONE_REASONS. Die
  // 404 eines Abos heisst nur "geloescht": die Schreibrouten lesen es ohne
  // Sichtbarkeitsfilter, ein fremdes privates Abo endet mit 403. Ein Loeschen
  // mit diesem Grund ist deshalb ein Erfolg (isAlreadyDeleted).
  ['subscriptions_subscription_not_found', 'subscriptions.errorSubscriptionGone'],
  // Ein abgeschlossenes Abo laesst sich nicht als bezahlt markieren (#2011).
  ['subscriptions_subscription_completed', 'subscriptions.errorSubscriptionCompleted'],
  ['subscriptions_no_exchange_rate', 'subscriptions.errorNoExchangeRate'],
  // The earlier payments (#1056).
  ['subscriptions_history_range', 'subscriptions.errorHistoryRange'],
  ['subscriptions_history_not_past', 'subscriptions.errorHistoryNotPast'],
  ['subscriptions_history_too_long', 'subscriptions.errorHistoryTooLong'],
  ['subscriptions_history_too_many', 'subscriptions.errorHistoryTooMany'],
  ['subscriptions_history_changed', 'subscriptions.errorHistoryChanged'],
  ['subscriptions_history_not_booked', 'subscriptions.errorHistoryNotBooked'],
  ['subscriptions_category_not_found', 'subscriptions.errorCategoryGone'],
  ['subscriptions_payment_method_not_found', 'subscriptions.errorPaymentMethodGone'],
  // Nicht die Kategorie, um die es geht, sondern die im Abo-Dialog GEWAEHLTE:
  // der Dialog bleibt offen und bietet die aktuellen an.
  ['subscriptions_selected_category_not_found', 'subscriptions.errorSelectedCategoryGone'],
  ['subscriptions_selected_payment_method_not_found', 'subscriptions.errorSelectedPaymentMethodGone'],
  ['subscriptions_account_not_found', 'subscriptions.errorAccountGone'],
  ['subscriptions_category_exists', 'subscriptions.errorCategoryExists'],
  ['subscriptions_payment_method_exists', 'subscriptions.errorPaymentMethodExists'],
  // Eingaben, die der Abo-Dialog durchlaesst und erst der Server prueft.
  ['subscriptions_end_before_next_payment', 'subscriptions.errorEndBeforeNextPayment'],
  ['subscriptions_occurrence_count_too_low', 'subscriptions.errorOccurrenceCountTooLow'],
  ['subscriptions_logo_content_mismatch', 'subscriptions.errorLogoContentMismatch'],
  // Die Logo-Suche hat geantwortet, aber nichts Brauchbares gefunden.
  ['subscriptions_no_logo_found', 'subscriptions.logoSearchEmpty'],
  // Inventar (#1909). Die "gibt es nicht mehr" stehen auch in GONE_REASONS.
  // Gegenstaende haben keine Sichtbarkeit: die 404 heisst "geloescht". Ein
  // Loeschen mit diesem Grund ist deshalb ein Erfolg (isAlreadyDeleted).
  ['inventory_item_not_found', 'inventory.errorItemGone'],
  // Die Frist, die als erledigt markiert werden sollte, steht nicht mehr am
  // Gegenstand (beim Bearbeiten entfernt).
  ['inventory_tracked_date_not_found', 'inventory.errorTrackedDateGone'],
  // Der im Formular GEWAEHLTE Ort fehlt: das Formular bleibt offen und bietet
  // die aktuellen Orte an.
  ['inventory_selected_location_not_found', 'inventory.errorSelectedLocationGone'],
  // Die Buchung, die verknuepft, vorbelegt oder geloest werden sollte, gibt es
  // nicht mehr (geloescht, oder fuer diese Person nicht mehr sichtbar).
  ['inventory_booking_not_found', 'inventory.errorBookingGone'],
  ['inventory_booking_already_linked', 'inventory.errorBookingAlreadyLinked'],
  // Notizen (#1909). Notizen haben keine Sichtbarkeit: die 404 heisst
  // "geloescht", ein Loeschen mit diesem Grund ist ein Erfolg.
  ['notes_note_not_found', 'notes.errorNoteGone'],
  // Eine im Editor GEWAEHLTE Kategorie gibt es nicht mehr: der Editor bleibt
  // offen und bietet die aktuellen Kategorien an.
  ['notes_selected_category_not_found', 'notes.errorSelectedCategoryGone'],
  // Kontakte (#1909). Die 404 heisst "geloescht", ein Loeschen mit diesem
  // Grund ist ein Erfolg.
  ['contacts_contact_not_found', 'contacts.errorContactGone'],
  // Geburtstage (#1909), ebenso.
  ['birthdays_birthday_not_found', 'birthdays.errorBirthdayGone'],
  // Verknuepfen im Geburtstag-Dialog (R22, D7): der GEWAEHLTE Kontakt hat
  // inzwischen einen anderen Geburtstag, oder es gibt ihn nicht mehr - der
  // Dialog bleibt offen und frischt die Auswahl auf.
  ['birthdays_contact_linked', 'birthdays.errorContactLinked'],
  ['birthdays_selected_contact_not_found', 'contacts.errorContactGone'],
  // Die im Kontaktformular GEWAEHLTE Kategorie gibt es nicht mehr: das
  // Formular bleibt offen und bietet die aktuellen Kategorien an.
  ['contacts_selected_category_not_found', 'contacts.errorSelectedCategoryGone'],
  // Ein Feld, das der Server abweist (#1909): je Feld ein ganzer Satz, die
  // Grenze als Zahl (CASE_PARAMS). Erreicht vor allem der vCard-Import, dessen
  // Toast bis dahin den englischen Servertext zeigte, weil der das Feld nannte.
  // Das Formular begrenzt seine Felder nicht alle selbst und trifft sie auch.
  ['contacts_name_too_long', 'contacts.errorNameTooLong'],
  ['contacts_phone_too_long', 'contacts.errorPhoneTooLong'],
  ['contacts_email_too_long', 'contacts.errorEmailTooLong'],
  ['contacts_address_too_long', 'contacts.errorAddressTooLong'],
  ['contacts_notes_too_long', 'contacts.errorNotesTooLong'],
  ['contacts_birthday_invalid', 'contacts.errorBirthdayInvalid'],
  // Das Foto (#2128): drei Absagen, drei Saetze. "Zu gross" und "kein Bild"
  // verlangen Verschiedenes vom Absender, und der dritte Fall - Inhalt passt
  // nicht zum angegebenen Typ - ist der, den ein umbenanntes .heic trifft.
  // `contacts_photo_unreadable` kommt nicht aus dem Formular, sondern von
  // GET /:id/photo bei einem Spaltenwert, der kein Bild ist.
  ['contacts_photo_too_large', 'contacts.errorPhotoTooLarge'],
  ['contacts_photo_not_an_image', 'contacts.errorPhotoNotAnImage'],
  ['contacts_photo_type_mismatch', 'contacts.errorPhotoTypeMismatch'],
  ['contacts_photo_unreadable', 'contacts.errorPhotoUnreadable'],
  // Die Mehrfachfelder des Formulars (phones, emails, addresses): je Fall ein
  // ganzer Satz, der das Feld selbst nennt - nie ein eingesetztes Nomen. Eine
  // zu lange Nummer oder Adresse in der Liste ist derselbe Satz wie im
  // Einzelfeld oben, nur mit der Grenze der Liste. `*_entry_invalid` deckt,
  // was nur ein API-Client falsch schicken kann (server/routes/contacts.js).
  ['contacts_phone_entry_invalid', 'contacts.errorPhoneEntryInvalid'],
  ['contacts_phones_too_many', 'contacts.errorPhonesTooMany'],
  ['contacts_phone_label_too_long', 'contacts.errorPhoneLabelTooLong'],
  ['contacts_email_entry_invalid', 'contacts.errorEmailEntryInvalid'],
  ['contacts_email_invalid', 'contacts.errorEmailInvalid'],
  ['contacts_emails_too_many', 'contacts.errorEmailsTooMany'],
  ['contacts_email_label_too_long', 'contacts.errorEmailLabelTooLong'],
  ['contacts_address_entry_invalid', 'contacts.errorAddressEntryInvalid'],
  ['contacts_addresses_too_many', 'contacts.errorAddressesTooMany'],
  ['contacts_address_label_too_long', 'contacts.errorAddressLabelTooLong'],
  ['contacts_address_part_too_long', 'contacts.errorAddressPartTooLong'],
  // Orte und Kategorien des Inventars (#1909). Den Namen gibt es auf dieser
  // Ebene schon (`category_exists` deckt die Kategorien, oben); ein Ort oder
  // eine Kategorie, die inzwischen geloescht wurde, ist ein "gibt es nicht
  // mehr" - der Verwalter laedt nach, ein Loeschen ist ein Erfolg.
  ['inventory_location_exists', 'inventory.errorLocationExists'],
  ['inventory_location_not_found', 'inventory.errorLocationGone'],
  ['inventory_category_not_found', 'inventory.errorCategoryGone'],
  // Der Kategorie-Verwalter der uebrigen Module (#1909): Budget, Aufgaben,
  // Kontakte und Notizen sagen "gibt es nicht mehr" mit demselben Satz, der
  // Vorrat verwaltet Lagerorte.
  ['budget_category_not_found', 'category.errorGone'],
  ['budget_subcategory_not_found', 'category.errorSubGone'],
  ['tasks_category_not_found', 'category.errorGone'],
  ['contacts_category_not_found', 'category.errorGone'],
  ['notes_category_not_found', 'category.errorGone'],
  ['pantry_location_not_found', 'pantry.errorLocationGone'],
  ['pantry_location_exists', 'pantry.errorLocationExists'],
  ['pantry_location_last', 'pantry.errorLocationLast'],
  // Schritt-Uebernahme Einkauf -> Vorrat (#1630): die gewaehlte Zeile ist weg.
  ['pantry_target_not_found', 'recipes.errorSelectedPantryItemGone'],
  // Formular "DMS verbinden" (#1909): es prueft selbst nichts.
  ['dms_field_required', 'common.requiredFields'],
  ['dms_url_invalid', 'settings.dmsErrorUrlInvalid'],
  ['dms_account_exists', 'settings.dmsErrorAccountExists'],
  // Vorrat (#1448): ein Produkt ohne Charge wird geloescht, und im
  // Rueckgaengig-Fenster hat jemand wieder eine Charge eingebucht.
  ['pantry_product_has_batches', 'pantry.errorProductHasStock'],
  // Ein Produkt bearbeitet, zusammengefuehrt, mit Chargen geloescht (#1448,
  // Schritt 5): Name und Einheit eines anderen Produkts (die Seite fragt dann
  // nach dem Zusammenfuehren), verschiedene Einheiten, ein Produkt in sich
  // selbst, und die Chargen haben sich im Rueckgaengig-Fenster geaendert.
  ['pantry_product_exists', 'pantry.errorProductExists'],
  ['pantry_product_unit_mismatch', 'pantry.errorProductUnitMismatch'],
  ['pantry_product_merge_same', 'pantry.errorProductMergeSame'],
  ['pantry_product_batches_changed', 'pantry.errorProductBatchesChanged'],
  // Aufgaben (#1909). Die 404 heisst "geloescht oder nicht mehr sichtbar"
  // (privat gestellt) - fuer diese Person ist die Aufgabe in beiden Faellen
  // weg, ein Loeschen mit diesem Grund ist deshalb ein Erfolg.
  ['tasks_task_not_found', 'tasks.errorTaskGone'],
  // Die Aufgabe, an die eine neue Teilaufgabe sollte, ist inzwischen weg; ein
  // Kommentar, der geaendert oder geloescht werden sollte, ebenso (#1909).
  ['tasks_parent_not_found', 'tasks.errorParentGone'],
  ['task_template_not_found', 'tasks.errorTemplateGone'],
  ['task_template_too_large', 'tasks.errorTemplateTooLarge'],
  ['tasks_comment_not_found', 'tasks.errorCommentGone'],
  // Routinen (#1713): das Formular bietet den Schalter dort gar nicht an; eine
  // zweite Ansicht, die hinterherhinkt, kann die Absage trotzdem bekommen.
  ['tasks_routine_subtask', 'tasks.errorRoutine'],
  ['tasks_routine_needs_interval', 'tasks.errorRoutine'],
  ['tasks_routine_synced', 'tasks.errorRoutine'],
  // Eine Serie, deren Regel eine andere App fuehrt (#2506): abgehakt wird dort.
  // Alle Wege nach 'done' erreichen ihn (Liste, Wisch, Detail, Tablett, Kanban).
  ['task_foreign_series', 'tasks.errorForeignSeries'],
  // Dienstplan (#1909). Die "gibt es nicht mehr" stehen auch in GONE_REASONS;
  // die Seite laedt dann nach, ein Loeschen mit einem davon ist ein Erfolg.
  // Abweichung und Zusatzschicht sind fuer den Nutzer beide "ein Eintrag".
  ['schedule_shift_type_not_found', 'schedule.errorShiftTypeGone'],
  ['schedule_custom_field_not_found', 'schedule.errorCustomFieldGone'],
  ['schedule_pattern_not_found', 'schedule.errorPatternGone'],
  ['schedule_override_not_found', 'schedule.errorEntryGone'],
  ['schedule_extra_shift_not_found', 'schedule.errorEntryGone'],
  // Die im Dialog GEWAEHLTE Schichtart oder ein gewaehltes Feld fehlt: der
  // Dialog bleibt offen, die Seite dahinter kommt frisch.
  ['schedule_selected_shift_type_not_found', 'schedule.errorSelectedShiftTypeGone'],
  ['schedule_selected_custom_field_not_found', 'schedule.errorSelectedCustomFieldGone'],
  // Bis #1909 ordnete die Seite diese drei am WORTLAUT des Servers zu.
  ['schedule_shift_type_in_use', 'schedule.typeInUse'],
  ['schedule_cycle_length_conflict', 'schedule.cycleLengthConflictGeneric'],
  ['schedule_shift_type_required', 'schedule.shiftTypeRequiredError'],
  // Aelter als die Regel (#1777) und schon Teil der API: nur der Dienstplan
  // schickt ihn.
  ['range_reversed', 'schedule.rangeOrderError'],
  // Haushaltshilfe (#1909). Die "gibt es nicht mehr" stehen auch in
  // GONE_REASONS; die Seite laedt dann nach. Haushaltshilfe, Einsatz und
  // Aufgabe haben keine Sichtbarkeit: die 404 heisst "geloescht", ein Loeschen
  // mit diesem Grund ist ein Erfolg. Keine offene Sitzung beim Auschecken
  // heisst: jemand anderes hat schon ausgecheckt.
  ['housekeeping_worker_not_found', 'housekeeping.errorWorkerGone'],
  ['housekeeping_visit_not_found', 'housekeeping.errorVisitGone'],
  ['housekeeping_task_not_found', 'housekeeping.errorTaskGone'],
  ['housekeeping_open_session_not_found', 'housekeeping.errorAlreadyCheckedOut'],
  ['housekeeping_already_checked_in', 'housekeeping.errorAlreadyCheckedIn'],
  ['housekeeping_username_taken', 'join.usernameTaken'],
  ['housekeeping_username_invalid', 'setup.errorUsernameInvalid'],
  // Belohnungen (#1909). Die aelteren Gruende ohne Praefix (out_of_stock,
  // insufficient_funds, account_deactivated ...) liest die Seite selbst:
  // `account_deactivated` schickt auch die Kontoverwaltung, mit anderem Sinn.
  // Eine Praemie, die geloescht oder abgeschaltet wurde, ist "nicht mehr
  // verfuegbar"; Konto und Plan, die schon weg sind, sind beim Loeschen ein Erfolg.
  ['rewards_reward_not_found', 'rewards.errorRewardGone'],
  ['rewards_redemption_not_found', 'rewards.errorRequestGone'],
  ['rewards_redemption_decided', 'rewards.errorRequestDecided'],
  ['rewards_insufficient_points', 'rewards.errorNotEnoughPoints'],
  ['rewards_not_participating', 'rewards.errorNotParticipating'],
  ['rewards_money_account_not_found', 'rewards.errorMoneyAccountGone'],
  ['rewards_money_plan_not_found', 'rewards.errorMoneyPlanGone'],
  // Schnellzugriffe (#1909). Die 404 heisst "geloescht" - oder privat fuer
  // jemand anderen, was fuer diese Person dasselbe ist. Ein Loeschen mit diesem
  // Grund ist deshalb ein Erfolg. Die Grenze traegt ihre Zahl (CASE_PARAMS).
  ['quick_links_link_not_found', 'quickLinks.errorLinkGone'],
  ['quick_links_limit_reached', 'quickLinks.errorLimitReached'],
  // Rezeptdienste in den Kuechen-Einstellungen (#1909). Das private Netz nennt
  // im Satz den Schalter, den der Admin setzen kann - wie bisher der Servertext.
  ['recipe_providers_account_not_found', 'settings.recipeProviderErrorAccountGone'],
  ['recipe_providers_url_invalid', 'settings.recipeProviderErrorUrlInvalid'],
  ['recipe_providers_external_url_invalid', 'settings.recipeProviderErrorExternalUrlInvalid'],
  ['recipe_providers_private_network', 'settings.recipeProviderErrorPrivateNetwork'],
  ['recipe_providers_connection_failed', 'settings.recipeProviderErrorConnectionFailed'],
  ['recipe_providers_account_exists', 'settings.recipeProviderErrorAccountExists'],
  // Benachrichtigungskanaele (#2837): ein Ziel im privaten Netz, beim Speichern
  // oder erst beim Testversand, wenn der Name dorthin aufloest. Der Satz nennt
  // den Schalter, wie beim Rezeptdienst.
  ['notifications_private_network', 'settings.notificationChannelErrorPrivateNetwork'],
  // Der letzte gescheiterte Abgleich eines Kontos (#1909, Migration 255): der
  // Server speichert den Fall neben dem rohen Text, die Konto-Karte sagt den
  // Satz (server/services/recipe-providers/failure.js). Das private Netz oben
  // gilt auch hier.
  ['recipe_providers_sync_auth_failed', 'settings.recipeProviderErrorSyncAuth'],
  ['recipe_providers_sync_wrong_url', 'settings.recipeProviderErrorSyncWrongUrl'],
  ['recipe_providers_sync_http_status', 'settings.recipeProviderErrorSyncStatus'],
  ['recipe_providers_sync_timeout', 'settings.recipeProviderErrorSyncTimeout'],
  ['recipe_providers_sync_unreachable', 'settings.recipeProviderErrorSyncUnreachable'],
  ['recipe_providers_sync_certificate', 'settings.recipeProviderErrorSyncCertificate'],
  ['recipe_providers_sync_bad_response', 'settings.recipeProviderErrorSyncBadResponse'],
  // Kalender-Verwaltung (#1909). Der Kalender, der weg ist, steht auch in
  // GONE_REASONS: die Verwaltung laedt dann nach, ein Loeschen mit diesem Grund
  // ist ein Erfolg. Eine geaenderte Liste beim Umsortieren laedt ebenso nach
  // (pages/calendar/). Die Grenze des Namens traegt ihre Zahl (CASE_PARAMS).
  ['calendar_calendar_not_found', 'calendar.errorCalendarGone'],
  ['calendar_name_invalid', 'calendar.errorCalendarNameInvalid'],
  ['calendar_order_changed', 'calendar.errorCalendarOrderChanged'],
  // Deleting a local calendar with "move" (#2570): the target picked in the
  // dialog is the one being deleted - can only happen if another session
  // deleted calendars between opening the dialog and confirming it.
  ['calendar_move_target_same', 'calendar.errorMoveTargetSame'],
  // Termine (#1909). Den Termin gibt es nicht mehr (geloescht, oder fuer diese
  // Person nicht mehr sichtbar): die Seite laedt nach, ein Loeschen mit diesem
  // Grund ist ein Erfolg. Der im Termin-Dialog GEWAEHLTE Kalender fehlt: der
  // Dialog bleibt offen und bietet die aktuellen an. Die Gruende einer
  // Einzelausnahme ohne Praefix (invalid_recurrence_id ...) liest die Seite
  // selbst (occurrenceErrorMessage in pages/calendar/series-scope.ts).
  ['calendar_event_not_found', 'calendar.errorEventGone'],
  ['calendar_comment_not_found', 'tasks.errorCommentGone'],
  ['calendar_selected_calendar_not_found', 'calendar.errorSelectedCalendarGone'],
  // Ein geaendertes Vorkommen einer Serie aus CalDAV oder iCloud: beide liegen
  // dort in einem Objekt, einzeln loescht der Server es nicht.
  ['calendar_foreign_series_occurrence', 'calendar.errorForeignOccurrence'],
  // Eine Wiederholung ohne ein einziges Vorkommen ab dem Start (#960) und ein
  // Serienende vor dem Start (#1607): das Formular prueft das zweite selbst,
  // dieser Satz ist derselbe wie dort.
  ['calendar_series_no_occurrence', 'calendar.errorSeriesNoOccurrence'],
  ['calendar_series_ends_before_start', 'calendar.recurrenceEndBeforeStart'],
  // The event itself ends before it starts (#4021): the form checks it too, with this sentence.
  ['calendar_end_before_start', 'calendar.endBeforeStart'],
  // Die Serie aenderte sich in jeder Runde, waehrend die Kopien eines Anhangs
  // hochgeladen wurden (#2956): nichts ist gespeichert, nochmal speichern hilft.
  ['calendar_series_changed', 'calendar.errorSeriesChanged'],
  // Der Haken "Aus iCloud entfernen": in beiden Faellen ist nichts gespeichert.
  ['calendar_icloud_not_connected', 'calendar.errorIcloudNotConnected'],
  ['calendar_icloud_part_of_series', 'calendar.errorIcloudPartOfSeries'],
  // Personen einer Sync-Quelle oder eines Imports (#1897, #1221, #1940): die
  // Auswahl bietet nur Mitglieder an, beide Saetze erreicht nur ein veralteter
  // Stand (Person entfernt, Konto geloescht). Die Einkaufsliste nennt, warum
  // sie keine Personen traegt.
  ['calendar_assignee_not_member', 'settings.syncAssigneeNotMember'],
  ['calendar_assignee_unknown', 'settings.syncAssigneeUnknown'],
  ['reminder_list_assignee_not_tasks', 'settings.reminderListAssigneesTasksOnly'],
  // Einstellungen (#1909), was ueber einen Toast erreichbar ist. Die Quelle
  // geloescht, waehrend das Blatt offen stand; Outlook kann die Serie mit
  // Einzelausnahmen nicht uebernehmen.
  ['calendar_subscription_not_found', 'settings.icsSubscriptionGone'],
  ['outlook_auto_sync_overrides', 'settings.outlookAutoSyncOverrides'],
  // Mitglied entfernen: die Riegel in server/auth.js.
  ['own_account', 'settings.memberRemoveOwnAccount'],
  ['last_admin', 'settings.memberRemoveLastAdmin'],
  ['last_sso_admin', 'settings.memberRemoveLastSsoAdmin'],
  // Mitglied anlegen, bearbeiten, einladen (#1909). Die beiden Riegel oben
  // gelten auch beim Herabstufen. Das Formular prueft den Benutzernamen nicht
  // selbst, und ob er vergeben ist oder eine Adresse schon einem anderen
  // Mitglied gehoert, weiss nur der Server. Das Mitglied, das ein anderer Admin
  // inzwischen entfernt hat, steht auch in GONE_REASONS: die Verwaltung laedt nach.
  ['members_username_invalid', 'settings.memberErrorUsernameInvalid'],
  ['members_username_taken', 'settings.memberErrorUsernameTaken'],
  ['members_member_not_found', 'settings.memberErrorGone'],
  ['account_already_active', 'settings.memberAlreadyActiveError'],
  ['members_sso_email_required', 'settings.memberErrorSsoEmailRequired'],
  ['members_sso_email_ambiguous', 'settings.memberErrorSsoEmailAmbiguous'],
  // Home-Assistant-Bindung im Mitglieder-Dialog: die ID hat nicht 32 Hex-
  // Zeichen, gehoert schon einem anderen Mitglied, oder das Loesen nimmt einem
  // Konto ohne Passwort den einzigen Zugang.
  ['members_ha_user_id_invalid', 'settings.memberHomeAssistantUserIdInvalid'],
  ['members_ha_user_id_taken', 'settings.memberHomeAssistantUserIdTaken'],
  ['members_ha_unlink_no_password', 'settings.memberHomeAssistantUnlinkNoPassword'],
  // SSO-Verknuepfung im Konto-Blatt (#1909). Den letzten per SSO verknuepften
  // Administrator haelt `last_sso_admin` oben auch hier. Den Rest erreicht nur
  // ein veralteter Stand (ein zweiter Tab hat schon verknuepft oder geloest,
  // SSO wurde inzwischen abgeschaltet) oder ein Konto ohne Passwort.
  ['oidc_not_configured', 'settings.oidcLinkErrorNotConfigured'],
  ['oidc_already_linked', 'settings.oidcLinkError_already_linked'],
  ['oidc_not_linked', 'settings.oidcUnlinkNotLinked'],
  ['oidc_password_required', 'settings.oidcUnlinkNeedsPassword'],
  // Seite API-Zugriff (#1909): was das Formular zum Anlegen eines Tokens
  // erreicht. Der Name ist `required`, besteht er nur aus Leerzeichen, kommt er
  // leer an; die Person kann ein anderer Admin inzwischen geloescht haben.
  ['api_tokens_name_required', 'quickLinks.nameRequired'],
  ['api_tokens_name_too_long', 'settings.apiTokenErrorNameTooLong'],
  ['api_tokens_expiry_past', 'settings.apiTokenErrorExpiryPast'],
  ['api_tokens_subject_unknown', 'settings.syncAssigneeUnknown'],
  // Seite Wandtablets (#1909): ein zweiter Admin hat das Tablett oder sein
  // Geraet schon entfernt. Beide stehen auch in GONE_REASONS: die Seite laedt
  // die Liste nach.
  ['displays_display_not_found', 'settings.displayErrorGone'],
  ['displays_device_not_found', 'settings.displayDeviceErrorGone'],
  // Kalender-Sync und Kalender-Abos (#1909): was die App beim Verbinden eines
  // CalDAV- oder Apple-Kontos selbst kennt. Jede andere Absage ist die Antwort
  // des fremden Servers und kommt als Angabe (errorSentenceWithDetail). Ein
  // doppeltes Konto sagt denselben Satz wie bei CardDAV.
  ['caldav_account_exists', 'settings.cardavErrorDuplicate'],
  ['caldav_account_not_found', 'settings.caldavErrorAccountGone'],
  ['caldav_no_calendars', 'settings.caldavErrorNoCalendars'],
  // Das Konto aenderte sich in jedem Verbindungstest beim Speichern neuer
  // Zugangsdaten (#2947): nichts ist gespeichert, nochmal speichern hilft.
  ['caldav_account_changed', 'settings.caldavErrorAccountChanged'],
  ['outlook_account_not_found', 'settings.outlookErrorAccountGone'],
  ['apple_no_calendars', 'settings.caldavErrorNoCalendars'],
  ['apple_url_invalid', 'settings.icsErrorUrlScheme'],
  // Abo anlegen und einmaliger Import: der Abruf eines Feeds scheitert an
  // denselben Stellen wie der einer Abfuhr-Adresse. Die Saetze lauten gleich,
  // sind aber eigene Schluessel: die waste.*-Saetze gehoeren den waste_*-
  // Gruenden (test:waste-routes).
  ['calendar_subscription_name_invalid', 'settings.icsErrorNameInvalid'],
  ['calendar_ics_url_invalid', 'settings.icsErrorUrlInvalid'],
  ['calendar_ics_url_scheme', 'settings.icsErrorUrlScheme'],
  ['calendar_ics_private_address', 'settings.icsErrorPrivateAddress'],
  ['calendar_ics_http_status', 'settings.icsErrorHttpStatus'],
  ['calendar_ics_too_large', 'settings.icsErrorTooLarge'],
  ['calendar_ics_too_many_events', 'settings.icsErrorTooManyEvents'],
  // Stichwort einer Aufgabe, von einem anderen Geraet umbenannt oder geloescht.
  ['tasks_tag_not_found', 'tasks.errorTagGone'],
  // Immich-Bildschirmschoner in den Admin-Einstellungen (#1909). Die drei
  // Eingaben, die der Server beim Speichern abweist, und was der
  // Verbindungstest von Immich zurueckbekommt: ein abgelehnter API-Schluessel
  // (401/403 von Immich), ein anderer Fehlerstatus (mit Zahl, CASE_PARAMS),
  // keine Verbindung.
  ['immich_url_invalid', 'settings.immichErrorUrlInvalid'],
  ['immich_album_id_invalid', 'settings.immichErrorAlbumIdInvalid'],
  ['immich_api_key_invalid', 'settings.immichErrorApiKeyInvalid'],
  ['immich_not_configured', 'settings.immichErrorNotConfigured'],
  ['immich_api_key_rejected', 'settings.immichErrorApiKeyRejected'],
  ['immich_http_status', 'settings.immichErrorStatus'],
  ['immich_unreachable', 'settings.immichErrorUnreachable'],
  // Ein fremder Server (CalDAV, CardDAV, iCloud, WebDAV, Google, Outlook) hat
  // abgelehnt oder war nicht erreichbar (Phase 0, Abschnitt H): der Server
  // schickt die Klasse statt des Rohtexts. An den Stellen mit Angabe
  // (errorSentenceWithDetail) steht `detail` im Rahmen, sonst dieser Satz.
  ['remote_auth_failed', 'settings.remoteErrorAuthFailed'],
  ['remote_http_status', 'settings.remoteErrorStatus'],
  ['remote_unreachable', 'settings.remoteErrorUnreachable'],
  // Der Server hat geantwortet, fuehrt aber von https auf http.
  ['remote_redirect_refused', 'settings.remoteErrorRedirect'],
  ['remote_failed', 'settings.remoteErrorFailed'],
  // The last run of a CalDAV account (#3530): one calendar or list was not read,
  // or the run failed on this server and not at the remote one.
  ['caldav_sync_failed', 'settings.caldavSyncFailed'],
  ['caldav_sync_calendar_unreadable', 'settings.caldavSyncCalendarUnreadable'],
  ['caldav_sync_nothing_listed', 'settings.caldavSyncNothingListed'],
  // The account got another server or sign-in while this run waited for it: its
  // outcome is not recorded for this run, and a plain retry is the next step (#4136).
  ['caldav_account_changed_during_sync', 'settings.caldavSyncAccountChanged'],
  // A WebDAV backup route failed on this server - the local file or the
  // database, not the WebDAV server (#2622).
  ['backup_local_failed', 'settings.backupLocalFailed'],
]);

/**
 * Welche ZAHLEN ein Satz aus der Antwort einsetzen darf: Grund -> Namen (#1909).
 * Der Server gibt sie strukturiert mit (`params` neben `reason`), der Satz
 * traegt sie als `{{name}}`.
 *
 * Eine ALLOWLIST je Grund: nur diese Namen kommen in den Satz, nie ein
 * beliebiges Feld der Antwort, und nur als ganze Zahl (readParams). Fehlt eine
 * oder ist sie keine, sagt die App den allgemeinen Satz der Stelle - ein Satz
 * mit einem leeren Platzhalter waere schlechter als keiner. `count` steht hier
 * nie: der Name waehlt in t() die Pluralform.
 */
export const CASE_PARAMS: ReasonMap<string[]> = new Map<string, string[]>([
  ['waste_import_file_too_large', ['limit_mb']],
  ['waste_import_event_cap_exceeded', ['limit']],
  ['waste_import_instance_cap_exceeded', ['limit']],
  ['waste_import_label_cap_exceeded', ['limit']],
  ['waste_source_interval_invalid', ['min', 'max']],
  ['waste_source_fetch_http_status', ['status']],
  ['waste_source_fetch_too_large', ['limit_mb']],
  ['health_cycle_import_too_large', ['limit_kb']],
  ['health_cycle_import_too_many_rows', ['limit']],
  ['documents_folder_too_deep', ['limit']],
  ['quick_links_limit_reached', ['limit']],
  ['kitchen_transfer_too_large', ['limit']],
  ['contacts_name_too_long', ['limit']],
  ['contacts_phone_too_long', ['limit']],
  ['contacts_email_too_long', ['limit']],
  ['contacts_address_too_long', ['limit']],
  ['contacts_notes_too_long', ['limit']],
  ['contacts_phones_too_many', ['limit']],
  ['contacts_phone_label_too_long', ['limit']],
  ['contacts_emails_too_many', ['limit']],
  ['contacts_email_label_too_long', ['limit']],
  ['contacts_addresses_too_many', ['limit']],
  ['contacts_address_label_too_long', ['limit']],
  ['contacts_address_part_too_long', ['limit']],
  ['recipe_providers_sync_http_status', ['status']],
  ['recipes_import_http_status', ['status']],
  ['calendar_name_invalid', ['limit']],
  ['immich_http_status', ['status']],
  ['calendar_ics_http_status', ['status']],
  ['calendar_ics_too_large', ['limit_mb']],
  ['remote_http_status', ['status']],
]);

const PARAM_MAX = 1_000_000_000;

// Die feste Antwort eines gefangenen 500: sagt dem Admin nichts.
const NO_DETAIL = 'Internal server error.';

// Die Klasse eines Fehlers bei einem fremden Dienst (`detail`, Phase 0 H): ein
// Statuscode, ein Netzcode oder `timeout`/`blocked`/`redirect`, nie freier Text.
const REMOTE_DETAIL = /^(?:HTTP [1-5]\d\d|[A-Z][A-Z0-9_]{2,47}|timeout|blocked|redirect)$/;

/**
 * Die erlaubten Zahlen aus `params`, oder null, wenn eine fehlt oder keine ist.
 * Gelesen wird nur das eigene Feld eines schlichten Objekts; heraus kommt ein
 * neues Objekt mit genau den erlaubten Namen.
 */
function readParams(given: unknown, names: string[]): Record<string, number> | null {
  if (given === null || typeof given !== 'object' || Array.isArray(given)) return null;
  const out: Record<string, number> = {};
  for (const name of names) {
    const value = Object.prototype.hasOwnProperty.call(given, name)
      ? (given as Record<string, unknown>)[name]
      : undefined;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > PARAM_MAX) return null;
    out[name] = value;
  }
  return out;
}

/**
 * Gruende, die sagen: das Ding, auf das die Handlung zielte, gibt es nicht
 * mehr - der Stand der Seite ist also veraltet (jemand anderes im Haushalt hat
 * es geloescht). Die Seite laedt dann selbst nach, statt dem Nutzer dazu zu
 * raten (#1909); der Satz sagt nur noch, was passiert ist.
 *
 * Eine ALLOWLIST, kein Muster auf `_not_found` und nie der blanke Status 404:
 * ein Grund, den diese Liste nicht kennt, loest kein Nachladen aus. Jeder
 * Eintrag hat einen Satz in CASE_MESSAGES, und jeder `*_not_found` dort steht
 * hier - beides haelt test:friendly-error.
 */
export const GONE_REASONS: ReasonSet = new Set<string>([
  'shopping_list_not_found',
  'shopping_item_not_found',
  'shopping_store_not_found',
  'shopping_category_not_found',
  'waste_type_not_found',
  'waste_selected_type_not_found',
  'waste_schedule_not_found',
  'waste_pickup_not_found',
  'waste_source_not_found',
  'waste_mapping_not_found',
  'waste_override_not_found',
  'waste_occurrence_not_found',
  'health_vital_not_found',
  'health_medication_not_found',
  'health_schedule_not_found',
  'health_dose_not_found',
  'health_lab_report_not_found',
  'health_lab_result_not_found',
  'health_activity_not_found',
  'health_prevention_type_not_found',
  'health_prevention_selected_type_not_found',
  'health_prevention_record_not_found',
  'health_nutrition_entry_not_found',
  'health_cycle_period_not_found',
  'health_cycle_log_not_found',
  'documents_folder_not_found',
  'documents_selected_folder_not_found',
  'documents_document_not_found',
  'dms_account_not_found',
  'dms_document_not_found',
  'recipes_recipe_not_found',
  'recipes_ingredient_not_found',
  'recipes_selected_pantry_item_not_found',
  'pantry_target_not_found',
  'meals_selected_recipe_not_found',
  'subscriptions_subscription_not_found',
  'subscriptions_category_not_found',
  'subscriptions_payment_method_not_found',
  'subscriptions_selected_category_not_found',
  'subscriptions_selected_payment_method_not_found',
  'subscriptions_account_not_found',
  'inventory_item_not_found',
  'inventory_tracked_date_not_found',
  'inventory_selected_location_not_found',
  'inventory_booking_not_found',
  'notes_note_not_found',
  'notes_selected_category_not_found',
  'contacts_contact_not_found',
  'birthdays_birthday_not_found',
  // Der im Geburtstag-Dialog GEWAEHLTE Kontakt (R22, D7): der Dialog bleibt
  // offen und bietet die aktuellen an.
  'birthdays_selected_contact_not_found',
  'contacts_selected_category_not_found',
  'inventory_location_not_found',
  'inventory_category_not_found',
  'budget_category_not_found',
  'budget_subcategory_not_found',
  'tasks_category_not_found',
  'contacts_category_not_found',
  'notes_category_not_found',
  'pantry_location_not_found',
  'tasks_task_not_found',
  'tasks_parent_not_found',
  'task_template_not_found',
  'tasks_comment_not_found',
  'schedule_shift_type_not_found',
  'schedule_custom_field_not_found',
  'schedule_pattern_not_found',
  'schedule_override_not_found',
  'schedule_extra_shift_not_found',
  'schedule_selected_shift_type_not_found',
  'schedule_selected_custom_field_not_found',
  'housekeeping_worker_not_found',
  'housekeeping_visit_not_found',
  'housekeeping_task_not_found',
  'housekeeping_open_session_not_found',
  'rewards_reward_not_found',
  'rewards_redemption_not_found',
  'rewards_money_account_not_found',
  'rewards_money_plan_not_found',
  'quick_links_link_not_found',
  'recipe_providers_account_not_found',
  'calendar_calendar_not_found',
  'calendar_event_not_found',
  'calendar_comment_not_found',
  'calendar_selected_calendar_not_found',
  'calendar_subscription_not_found',
  'caldav_account_not_found',
  'outlook_account_not_found',
  'tasks_tag_not_found',
  'members_member_not_found',
  'displays_display_not_found',
  'displays_device_not_found',
]);

/**
 * Sagt dieser Fehler, dass das Ziel der Handlung verschwunden ist?
 * Der Grund einer Absage (403) zaehlt nur an einer Absage - wie in `knownKey`.
 *
 * @param err
 */
export function isGone(err: unknown): boolean {
  const status = (err as ErrorLike | null | undefined)?.status ?? (err as ErrorLike | null | undefined)?.response?.status;
  return status !== 403 && GONE_REASONS.has((err as ErrorLike | null | undefined)?.data?.reason);
}

/**
 * War das LOESCHEN schon erledigt? Wer etwas loescht, das ein anderes
 * Haushaltsmitglied schon geloescht hat, bekommt "gibt es nicht mehr" - und hat
 * damit, was er wollte. Das ist kein Fehler, den die Seite melden muesste: kein
 * Toast, und die Zeile kommt nicht zurueck.
 *
 * Nur fuer den Loeschweg, und nur fuer den Grund des Dings, das geloescht
 * werden sollte: `reason` nennt der Aufrufer. Ein Loeschen, das an etwas
 * ANDEREM scheitert (die Liste des Artikels, ein unbekannter Grund, eine blanke
 * 404, eine Absage), bleibt ein Fehler. Abhaken oder Speichern auf einem
 * verschwundenen Ding fragen hier nie - sie behalten Toast und Nachladen.
 *
 * @param err
 * @param reason - der Grund "dieses Ding gibt es nicht mehr"
 */
export function isAlreadyDeleted(err: unknown, reason: string): boolean {
  return isGone(err) && (err as { data: { reason?: string } }).data.reason === reason;
}

/**
 * Der Satz, den die App fuer diesen Fehler SICHER kennt - oder nichts.
 * Eine Stelle fuer errorSentence, loadErrorSentence und unhandledErrorSentence,
 * damit alle dasselbe sagen.
 *
 * @param err
 * @returns Schluessel
 */
function knownKey(err: unknown): string | undefined {
  // Offline-Mutation (ApiError status 0).
  if ((err as ErrorLike | null | undefined)?.status === 0) return 'common.errorOfflineMutation';
  const reason = (err as ErrorLike | null | undefined)?.data?.reason;
  // Ein 503 waehrend eines Restores ist kein Serverfehler (#1431).
  if (reason === 'restore_in_progress') return 'common.errorRestoreInProgress';
  const status = (err as ErrorLike | null | undefined)?.status ?? (err as ErrorLike | null | undefined)?.response?.status;
  // EIN Satz fuer "das darfst du nicht" (#1640), derselbe wie in api.js. Nennt
  // die Absage einen Grund, fuer den es einen Satz gibt, dann dieser. Der Grund
  // einer Absage zaehlt nur an einer Absage, und umgekehrt.
  if (status === 403) return REFUSAL_MESSAGES.get(reason) ?? 'common.errorNoPermission';
  // Eine Bremse (429) sagt "kurz warten" in der Sprache der Oberflaeche. Bis
  // dahin kam ihr englischer Servertext durch ("Too many requests. Please wait
  // a moment." in deutscher UI, Critique 2026-10-16). Ein Fall mit eigenem
  // Satz behaelt diesen.
  if (status === 429) return CASE_MESSAGES.get(reason) ?? 'common.errorRateLimited';
  // Zu gross (413, #2973): oft antwortet nicht die App, sondern ein Reverse
  // Proxy davor mit HTML (nginx laesst ohne client_max_body_size nur 1 MB
  // durch). Ohne Rumpf sagten die Seiten dann "Unbekannter Fehler". Ein Fall
  // mit eigenem Satz behaelt diesen.
  if (status === 413) return CASE_MESSAGES.get(reason) ?? 'common.errorTooLarge';
  return CASE_MESSAGES.get(reason);
}

/**
 * Der Satz zu `knownKey`, fertig uebersetzt - oder nichts. Traegt der Fall
 * Zahlen (CASE_PARAMS), setzt t() sie ein; fehlen sie, gibt es keinen Satz,
 * und der Aufrufer sagt seinen allgemeinen.
 *
 * @param err
 * @returns
 */
function knownSentence(err: unknown): string | undefined {
  const key = knownKey(err);
  if (!key) return undefined;
  const reason = (err as ErrorLike | null | undefined)?.data?.reason;
  // Nur am Fall selbst: eine Absage (403) oder Offline mit demselben `reason`
  // im Rumpf hat einen anderen Satz bekommen und setzt nichts ein.
  const names = CASE_MESSAGES.get(reason) === key ? CASE_PARAMS.get(reason) : undefined;
  if (!names) return t(key);
  const params = readParams((err as ErrorLike | null | undefined)?.data?.params, names);
  return params ? t(key, params) : undefined;
}

/**
 * DER EINE WEG FUER DIE SEITEN (#1909): aus einem gefangenen Fehler der Satz,
 * den ein Toast zeigt. Bekannter Fall -> sein Satz, alles andere -> der
 * allgemeine Satz der Stelle. Der Text des Servers (`err.data.error`,
 * `err.message`) kommt hier nie heraus; aus der Antwort stammen hoechstens die
 * Zahlen, die CASE_PARAMS fuer den Fall freigibt.
 *
 * DER SATZ DER STELLE DARF SEIN OBJEKT NENNEN (Critique R21, D15): ein
 * zurueckgerollter Haken sagte nur "Ein Fehler ist aufgetreten." - weder welcher
 * Artikel noch dass er wieder offen steht noch was jetzt zu tun ist. `params`
 * setzt t() in den Satz der Stelle ein ("„Milch" ist wieder offen ...").
 *
 * @param err
 * @param [fallbackKey] - der allgemeine Satz dieser Stelle
 * @param [params] - Werte fuer den Satz der Stelle
 * @returns uebersetzter Satz
 */
export function errorSentence(err: unknown, fallbackKey = 'common.errorGeneric', params: Record<string, unknown> | undefined = undefined): string {
  return knownSentence(err) ?? (params ? t(fallbackKey, params) : t(fallbackKey));
}

/**
 * DIE AUSNAHME VON errorSentence (#1909): der Satz fuer den Admin, wenn ein
 * FREMDER Dienst etwas abgelehnt hat - WebDAV, CalDAV, CardDAV, Outlook, iCloud,
 * Google Drive. Die App kennt dessen Faelle nicht, und der Allgemeinsatz nimmt
 * dem Admin genau die Angabe, mit der er den Fehler findet. Die Angabe steht
 * deshalb in einem uebersetzten Rahmen (`{{error}}` in `frameKey`), wie
 * `bad_manifest` beim Modul-Laden: seit Phase 0 (Abschnitt H) die Klasse aus
 * `detail` (`HTTP 401`, `ECONNREFUSED`), nicht mehr der Rohtext des Dienstes -
 * der nannte Hosts, Ports und Pfade. Wo der Server ohne bekannten Fall einen
 * eigenen Satz in `error` schickt, steht dieser im Rahmen; ein bekannter Fall
 * ohne Klasse sagt seinen Satz (#2622).
 *
 * Nur fuer solche Stellen: test:frontend-audit fuehrt jede mit ihrem Grund in
 * TECHNICAL_DETAIL_SITES. Alles andere nimmt errorSentence.
 *
 * Offline, Absage, Bremse und Wiederherstellung sind keine Antwort des Dienstes
 * und behalten ihren Satz. Ein Fall aus CASE_MESSAGES sagt hier weniger als die
 * Angabe ("der Speicher hat nicht mitgespielt") und steht nur ohne sie.
 *
 * @param err
 * @param frameKey - Satz mit `{{error}}`
 * @param [fallbackKey] - der Satz, wenn der Server nichts Konkretes sagt
 * @returns uebersetzter Satz
 */
export function errorSentenceWithDetail(err: unknown, frameKey: string, fallbackKey = 'common.errorGeneric'): string {
  if (isServiceWorkerOffline(err)) return t('common.errorOffline');
  const known = knownSentence(err);
  if (known && !CASE_MESSAGES.has((err as ErrorLike | null | undefined)?.data?.reason)) return known;
  // Seit Phase 0 (Abschnitt H) schickt der Server bei einem fremden Dienst die
  // Klasse in `detail` (`HTTP 401`, `ECONNREFUSED`, `timeout`) und einen festen
  // englischen Satz in `error`. Die Klasse kommt in den Rahmen; ohne sie sagt
  // ein `remote_*`-Grund seinen Satz, nie den englischen.
  const remote = typeof (err as ErrorLike | null | undefined)?.data?.detail === 'string' ? (err as { data: { detail: string } }).data.detail.trim() : '';
  // `redirect` allein sagt niemandem etwas: im Rahmen steht der ganze Satz.
  if (REMOTE_DETAIL.test(remote)) return t(frameKey, { error: remote === 'redirect' ? t('settings.remoteErrorRedirect') : remote });
  // Without a class a case the app knows says its own sentence (#2622): the
  // server's `error` is a fixed English sentence there ("WebDAV upload
  // failed."), never something to frame. A case whose numbers are missing
  // says the sentence of the place.
  if (CASE_MESSAGES.has((err as ErrorLike | null | undefined)?.data?.reason)) return known ?? t(fallbackKey);
  const detail = typeof (err as ErrorLike | null | undefined)?.data?.error === 'string' ? (err as { data: { error: string } }).data.error.trim() : '';
  if (detail && detail !== NO_DETAIL) return t(frameKey, { error: detail });
  return known ?? t(fallbackKey);
}

/**
 * DER SATZ FUER DAS, WAS KEINE SEITE SELBST FAENGT (#1909): Fehlerbildschirm
 * und unbehandelte Rejection im Router. Bekannter Fall, offline, 404, 5xx, Zeitueberschreitung, Netzfehler -, nur
 * kommt an einer unbekannten Antwort (400, 409) oder einem Wurf im Code nie
 * dessen Text heraus, sondern der unerwartete Fehler. Die rohe Meldung steht
 * beim Fehlerbildschirm in den aufklappbaren Details.
 *
 * Offline-Mutation (status 0) zuerst: loadErrorSentence sagte dort "keine
 * Verbindung", der Satz einer gescheiterten Aenderung ist der genauere.
 *
 * @param err
 * @returns uebersetzter Satz
 */
export function unhandledErrorSentence(err: unknown): string {
  if ((err as ErrorLike | null | undefined)?.status === 0) return errorSentence(err);
  return loadErrorSentence(err) ?? errorSentence(err, 'common.unexpectedError');
}

/**
 * DER SATZ FUER EINEN FEHLGESCHLAGENEN LADEVORGANG (Critique R19, 2026-10-16) -
 * oder nichts, wenn die Ursache unbekannt ist.
 *
 * Bis hierher sagte jeder Ladefehler fest "Bitte pruefe die Verbindung", auch
 * bei einer Bremse (429) oder einem Serverfehler: die Familie suchte den Fehler
 * am eigenen WLAN, waehrend der Server nur kurz warten wollte. Die Zuordnung
 * kennt dieselben Faelle wie unhandledErrorSentence, und der Text des Servers
 * kommt hier nie heraus. Bei einer unbekannten Ursache (400, 409 ohne Grund) bleibt
 * der allgemeine Satz des Aufrufers stehen - `mountLoadError` und der
 * Fehlerzustand der Shell nehmen ihn als Rueckfall.
 *
 * Der Statuscode steht NICHT im Satz: er gehoert in die aufklappbaren Details.
 *
 * @param {unknown} err
 * @returns {string|undefined}
 */
/**
 * Die 503 des Service Workers (`{ error: 'offline' }`, sw.js networkFirstApi):
 * keine Antwort des Servers, sondern kein Netz. Eine Stelle fuer die Frage,
 * damit niemand dafuer `err.data.error` selbst liest.
 */
export function isServiceWorkerOffline(err: unknown): boolean {
  const status = (err as ErrorLike | null | undefined)?.status ?? (err as ErrorLike | null | undefined)?.response?.status;
  return status === 503 && (err as ErrorLike | null | undefined)?.data?.error === 'offline';
}

export function loadErrorSentence(err: unknown): string | undefined {
  const status = (err as ErrorLike | null | undefined)?.status ?? (err as ErrorLike | null | undefined)?.response?.status;
  // Ohne Netz: der Browser weiss es (onLine), oder der Service Worker hat fuer
  // eine nicht gecachte Abfrage sein 503 `{ error: 'offline' }` geantwortet
  // (sw.js, networkFirstApi) - das ist kein Serverfehler.
  if (status === 0 || !navigator.onLine) return t('common.errorOffline');
  if (isServiceWorkerOffline(err)) return t('common.errorOffline');
  const known = knownSentence(err);
  if (known) return known;
  if (status === 404) return t('common.errorNotFound');
  if ((status as number) >= 500) return t('common.errorServer');
  if ((err as ErrorLike | null | undefined)?.name === 'AbortError' || (err as ErrorLike | null | undefined)?.name === 'TimeoutError') return t('common.errorTimeout');
  // Keine Antwort, obwohl der Browser sich fuer online haelt: das Netz auf dem
  // Weg (WLAN, Proxy, Server aus). Genau dafuer ist der Verbindungssatz da.
  if (/Failed to fetch|NetworkError|Load failed/i.test((err as ErrorLike | null | undefined)?.message || '')) return t('common.loadErrorDescription');
  return undefined;
}
