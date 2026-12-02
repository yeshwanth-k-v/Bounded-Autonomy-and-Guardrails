import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { REFACTORING_SUGGESTER_PROMPT } from '../prompts';

/**
 * Refactoring Suggester Agent Definition
 * Specializes in recommending architectural improvements and refactoring opportunities
 */
export const refactoringSuggester: AgentDefinition = {
  description: 'Recommends refactoring opportunities including architectural improvements, extract functions, rename, modernization, and pattern improvements',
  prompt: REFACTORING_SUGGESTER_PROMPT,
  model: 'inherit',
  tools: ['Read', 'Grep', 'Glob', 'Skill']
};