import { fitnessTools } from './fitness.js';
import { supportTools } from './support.js';
import { taskTools } from './tasks.js';
import type { SpecialistName, Tool } from './tool.js';

/** Every tool, once. The specialists each get their own few; MCP offers all of them. */
export const tools: Tool[] = [...taskTools, ...fitnessTools, ...supportTools];

export const toolsOf = (specialist: SpecialistName) => tools.filter((t) => t.specialist === specialist);

export const findTool = (name: string) => tools.find((t) => t.name === name);
