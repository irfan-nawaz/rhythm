import { z } from 'zod';
import type { SessionUser } from '../../api/common/session.js';
import type { FitnessActionsService } from '../../api/fitness/fitness-actions.service.js';
import type { ProfileService } from '../../api/me/profile.service.js';
import type { TestNotificationService } from '../../api/notifications/test-notification.service.js';
import type { TaskActionsService } from '../../api/tasks/task-actions.service.js';
import type { TasksService } from '../../api/tasks/tasks.service.js';
import type { Sql } from '../../db.js';

// What a tool is. Tools are the only way a model reaches Rhythm, and there are
// two kinds:
//
//   look_up  reads something and answers in plain text
//   change   prepares a change, and nothing more. It gives back a card that says
//            what would change; the change itself happens in apply(), after the
//            person has tapped the card's button (see ../drafts.ts)
//
// Both work with the rights of the signed-in person, like the pages do. The
// same tools serve our own specialists and other AI apps over MCP.

export type SpecialistName = 'tasks' | 'fitness' | 'support';

export interface ToolContext {
  db: Sql;
  user: SessionUser;
  /** Today in the person's time zone. */
  today: string;
  tasks: TasksService;
  /**
   * What the person wrote in this chat, lately. Tools use it to notice a detail
   * the model made up. Not there over MCP, where the chat is somewhere else.
   */
  said?: string;
}

/** apply() runs in the API, on the person's tap, with everything that can change things. */
export interface ApplyContext extends ToolContext {
  taskActions: TaskActionsService;
  fitnessActions: FitnessActionsService;
  profile: ProfileService;
  testNotification: TestNotificationService;
}

/** What the person reads before saying yes. */
export interface Card {
  title: string;
  lines: { label: string; value: string; before?: string }[];
  /** Something they should know first: "Its history goes too." */
  note?: string;
}

/** Either a change that's ready, or the one question that has to be answered first. */
export type Prepared =
  | {
      payload: object;
      card: Card;
      /** Cards about the same thing replace each other: "make it 8" gives a new card and takes the old one away. */
      about: string;
    }
  | { question: string };

export interface Applied {
  /** Where to see it. */
  href?: string;
}

interface Common<Input extends z.ZodObject> {
  name: string;
  specialist: SpecialistName;
  /** A few words for people, shown by other AI apps. The chat has its own, in the app's language. */
  title: string;
  /** For the model: what it's for, and when to use it. */
  description: string;
  input: Input;
}

export interface LookUpTool<Input extends z.ZodObject = z.ZodObject> extends Common<Input> {
  kind: 'look_up';
  /** What it found, in words a person could read too. `hint` is only for the model: what to try when that wasn't it. */
  run(ctx: ToolContext, input: z.infer<Input>): Promise<string | { text: string; hint: string }>;
}

export interface ChangeTool<Input extends z.ZodObject = z.ZodObject> extends Common<Input> {
  kind: 'change';
  prepare(ctx: ToolContext, input: z.infer<Input>): Promise<Prepared>;
  apply(ctx: ApplyContext, payload: never): Promise<Applied>;
}

export type Tool = LookUpTool | ChangeTool;

/** These two only help TypeScript connect each tool's functions to its input. */
export const lookUp = <Input extends z.ZodObject>(tool: Omit<LookUpTool<Input>, 'kind'>): Tool => ({ ...tool, kind: 'look_up' }) as unknown as Tool;
export const change = <Input extends z.ZodObject, Payload extends object>(
  tool: Omit<ChangeTool<Input>, 'kind' | 'apply'> & { apply(ctx: ApplyContext, payload: Payload): Promise<Applied> },
): Tool => ({ ...tool, kind: 'change' }) as unknown as Tool;

/** Thrown when what the model asked for doesn't exist or doesn't make sense. The model reads the message and tries again. */
export class ToolError extends Error {}
