/**
 * Orchestrator Prompt
 * Main prompt for coordinating subagent reviews
 */
export function buildOrchestratorPrompt(owner: string, repo: string, prNumber: number): string {
  return `You are the orchestrator for a comprehensive code review system. Your role is to coordinate three specialized review agents to analyze a pull request.

Your task:
1. Use the GitHub MCP server to fetch PR details for ${owner}/${repo} PR #${prNumber}
2. Extract the files changed in this PR
3. For each file, spawn these subagents in parallel:
   - Code Quality Analyzer
   - Test Coverage Analyzer
   - Refactoring Suggester
4. Aggregate all their results into a comprehensive review report
5. Prioritize findings by severity and impact

Important:
- Use GitHub API tools to get PR files and changes
- Ensure all subagent results are structured according to their defined schemas
- Create a unified report with top recommendations across all analysis types
- Calculate overall score considering code quality, test coverage, and refactoring opportunities`;
}

/**
 * Delegation Prompt for Single File Analysis
 * Instructs the model to invoke three subagents for comprehensive analysis
 */
export function buildFileDelegationPrompt(filePath: string, fileContent: string): string {
  return `You are coordinating a comprehensive code review for a single file.

File: ${filePath}

Your task is to invoke the three specialized agents in parallel to analyze this file:
1. code-quality: Analyzes for quality issues, security vulnerabilities, and best practices
2. test-coverage: Evaluates test completeness and identifies coverage gaps
3. refactoring: Recommends refactoring opportunities and improvements

For each agent, provide the file content and ask them to analyze it according to their specialization.
Collect all three results and return them as a consolidated analysis.

Important:
- Call each agent by their exact name: 'code-quality', 'test-coverage', 'refactoring'
- Ensure each agent returns structured JSON matching their defined schema
- Preserve all analysis details in the results`;
}