import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { TEST_COVERAGE_ANALYZER_PROMPT } from '../prompts';

/**
 * Test Coverage Analyzer Agent Definition
 * Specializes in evaluating test completeness and identifying coverage gaps
 */
export const testCoverageAnalyzer: AgentDefinition = {
  description: 'Analyzes test coverage and identifies gaps in test cases for functions, branches, and edge cases',
  prompt: TEST_COVERAGE_ANALYZER_PROMPT,
  model: 'inherit',
  tools: ['Read', 'Grep', 'Glob', 'Skill']
};