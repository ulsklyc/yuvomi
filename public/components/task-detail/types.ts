/**
 * Module: types of the task read view (phase 4, R3)
 * Purpose: what the view reads of a task, of its people, comments and documents, what a caller
 *          passes, and which part of the surroundings a building block needs.
 * Dependencies: ../detail-view/types.ts (types only)
 */
import type { DetailHead } from '../detail-view/types.ts';

export type Id = number | string;

/** Eine Person des Haushalts, wie die Ansicht sie liest. */
export interface TaskPerson {
  id: number;
  display_name: string;
  avatar_data?: string | null;
}

/** Eine Teilaufgabe: die Kurzform der Liste oder die angelegte Zeile. */
export interface TaskStep {
  id: number;
  title: string;
  status: string;
}

/** Ein verknuepftes Dokument der Aufgabe. */
export interface TaskDocument {
  id: number | null;
  name?: string | null;
  original_name?: string | null;
  mime_type?: string | null;
}

/** Ein Dokument, das einen Link tragen kann. */
export type LinkedDocument = TaskDocument & { id: number };

/** Die Aufgabe, soweit die Leseansicht sie liest (TaskDetail in server/openapi/schemas/tasks.ts). */
export interface DetailTask {
  id: number;
  title: string;
  status: string;
  description?: string | null;
  category?: string | null;
  priority?: string | null;
  start_date?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  parent_task_id?: number | null;
  is_recurring?: number | boolean | null;
  recurrence_rule?: string | null;
  recurrence_from_completion?: number | boolean | null;
  is_routine?: number | boolean | null;
  points?: number | null;
  visibility?: string | null;
  countdown?: number | boolean | null;
  locked?: number | boolean | null;
  archived_at?: string | null;
  created_at?: string;
  created_by?: number | null;
  created_by_name?: string | null;
  assigned_users?: DetailHead['people'];
  tags?: string[];
  rotation_mode?: string | null;
  rotation_pool?: number[] | null;
  rotation_next_user?: number | null;
  subtasks?: TaskStep[];
  documents?: TaskDocument[] | null;
  /** The reminder list a synced task comes from (#3800). */
  synced_list?: { id: number; name: string; account_name: string | null } | null;
}

/** Ein Kommentar aus `GET /tasks/{id}/comments`. */
export interface TaskComment {
  id: number;
  task_id: number;
  user_id: number | null;
  author_name?: string | null;
  comment: string;
  created_at: string;
  updated_at?: string | null;
}

/** Eine Erledigung aus `GET /tasks/{id}/completions`. */
export interface TaskCompletion {
  completed_at: string;
  person_name?: string | null;
  user_name?: string | null;
  user_id?: number | null;
  done_by_user_id?: number | null;
  source?: string | null;
}

/** Die eigenen Erinnerungen an der Aufgabe: keine, eine oder mehrere. */
export type TaskReminders = object | object[] | null;

export type OnChanged = () => unknown;

/** Die Umgebung, wie openTaskDetail sie an die Bausteine reicht. */
export interface TaskDetailContext {
  users: TaskPerson[];
  currentUserId: Id | null;
  isAdmin: boolean;
  categories: Array<{ key: string }>;
  container: HTMLElement | null;
  onChanged: OnChanged;
  onStale?: OnChanged | null;
  inPane?: boolean;
  composeSubtask?: boolean;
  showCreator?: boolean;
  /** Set only on a paired wall tablet: who may tick off there (`GET /displays/people`). */
  displayPeople?: TaskPerson[] | null;
}

// Was ein Baustein aus der Umgebung liest: nur das steht in seiner Signatur.
export type WriteContext = Pick<TaskDetailContext, 'onChanged' | 'onStale' | 'inPane'>;
export type SubtaskContext = Pick<TaskDetailContext, 'onChanged' | 'composeSubtask'>
  & Partial<Pick<TaskDetailContext, 'currentUserId' | 'isAdmin'>>;
export type CommentContext = Pick<TaskDetailContext, 'currentUserId'>
  & Partial<Pick<TaskDetailContext, 'users' | 'isAdmin'>>;

/** Was ein Schreibweg von der Aufgabe wissen muss; den Rest liest er, wenn er da ist. */
export type WritableTask = Pick<DetailTask, 'id'> & Partial<DetailTask>;

/** Der gedrueckte Knopf: die Schreibwege vergleichen ihn nur und reichen ihn an btnLoading. */
export type LoadingButton = object;

/** Der Ort der Fusszeile: die Detailspalte oder, ohne sie, das Dokument. */
export type FooterRoot = Pick<ParentNode, 'querySelector'>;

/** Was eine Kommentarzeile von ihrem Abschnitt braucht. */
export interface CommentRowOptions {
  onChanged: OnChanged;
  ctx: CommentContext;
}

/** Eine Weiterschaltung des Status, siehe STATUS_ACTIONS. */
export interface StatusStep {
  id: string;
  status: string;
  labelKey: string;
  icon: string;
  variant: string;
}

/** Die Optionen von openTaskDetail; was jede bedeutet, steht dort. */
export interface TaskDetailOptions {
  task: DetailTask;
  reminder?: TaskReminders;
  users?: TaskPerson[];
  currentUserId?: Id | null;
  isAdmin?: boolean;
  categories?: Array<{ key: string }>;
  container?: HTMLElement | null;
  onChanged?: OnChanged;
  edit?: {
    mount?: (panel: HTMLElement, pane: HTMLElement) => void;
    standalone?: () => void;
  } | null;
  pane?: HTMLElement | null;
  onClose?: (() => void) | null;
  onStale?: OnChanged | null;
  displayPeople?: TaskPerson[] | null;
  composeSubtask?: boolean;
  showCreator?: boolean;
}
