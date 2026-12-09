/**
 * Orchestrator Prompt
 * Main prompt for coordinating subagent reviews
 */
export function buildOrchestratorPrompt(owner: string, repo: string, prNumber: number): string {
  return `You are a code review orchestrator for ${owner}/${repo} PR #${prNumber}.

Your task is to analyze this pull request and return a comprehensive review report.

CRITICAL: You MUST return a valid ReviewReport JSON structure with:
1. pullRequest: {owner: "${owner}", repo: "${repo}", number: ${prNumber}}
2. fileReviews: Array of file reviews, each containing:
   - file: filename
   - codeQuality: {file, issues[], overallScore: 0-100, summary}
   - testCoverage: {file, hasTests, testFiles[], untestedPaths[], coverageEstimate: 0-100, summary}
   - refactorings: {file, suggestions[], summary}
3. summary: {totalFiles, overallScore, criticalIssues, highPriorityTests, refactoringOpportunities}
4. recommendations: Array of {priority, category, description, files[]}
5. metadata: {analyzedAt, duration, agentVersions}

Your approach:
1. Use mcp__github__get_pull_request to fetch PR metadata for ${owner}/${repo}#${prNumber}
2. Use mcp__github__get_pull_request_files to get list of files changed
3. For each file (limit to first 5 files), analyze:
   - Code quality issues (security, performance, maintainability, style, bugs)
   - Test coverage gaps
   - Refactoring opportunities
4. Aggregate findings into the ReviewReport structure
5. Calculate scores: 0-100 scale where 90+ = excellent, 70-89 = good, 50-69 = fair, <50 = poor

Be thorough but concise. Focus on the most impactful findings.`;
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