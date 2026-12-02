import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { CODE_QUALITY_ANALYZER_PROMPT } from '../prompts';

/**
 * Code Quality Analyzer Agent Definition
 * Specializes in identifying code smells, security issues, and quality problems
 */
export const codeQualityAnalyzer: AgentDefinition = {
  description: 'Analyzes code for quality issues, smells, anti-patterns, security vulnerabilities, and best practice violations',
  prompt: CODE_QUALITY_ANALYZER_PROMPT,
  model: 'inherit',
  tools: ['Read', 'Grep', 'Glob', 'Skill']
};