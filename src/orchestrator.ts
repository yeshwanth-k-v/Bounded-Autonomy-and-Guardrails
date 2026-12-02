import { query, type Options, type AgentDefinition, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { ReviewReport, ReviewReportSchema } from './types/report-types';
import {
  CodeQualityResult,
  CodeQualityResultSchema,
  TestCoverageResult,
  TestCoverageResultSchema,
  RefactoringSuggestion,
  RefactoringSuggestionSchema
} from './types/analysis-results';
import {
  codeQualityAnalyzer,
  testCoverageAnalyzer,
  refactoringSuggester
} from './agents';
import { buildOrchestratorPrompt, buildFileDelegationPrompt } from './prompts';
import { mcpServersConfig } from './config/mcp.config';
import { logger } from './utils/logger';
import { withTimeout, withRetry } from './utils/error-handler';

/**
 * Orchestrator configuration options
 */
export interface OrchestratorOptions {
  model?: string;
  timeout?: number;
  enableRateLimit?: boolean;
}

interface FileReview {
  file: string;
  codeQuality: CodeQualityResult;
  testCoverage: TestCoverageResult;
  refactorings: RefactoringSuggestion;
}

/**
 * Main Code Review Orchestrator
 * Coordinates subagents to analyze pull requests and generate comprehensive reports
 */
export class CodeReviewOrchestrator {
  private model: string;
  private timeout: number;
  private mcpServerConfig: Record<string, any>;

  constructor(options: OrchestratorOptions = {}) {
    this.model = options.model || process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929';
    this.timeout = options.timeout || 300000; // 5 minutes per agent
    this.mcpServerConfig = {
      github: mcpServersConfig.github,
      eslint: mcpServersConfig.eslint
    };
  }

  /**
   * Review a pull request using parallel subagent analysis
   * @param owner - Repository owner
   * @param repo - Repository name
   * @param prNumber - Pull request number
   * @returns Complete review report
   */
  async reviewPullRequest(
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<ReviewReport> {
    const startTime = Date.now();
    logger.info('Starting PR review', { owner, repo, prNumber });

    try {
      logger.debug('Fetching PR details from GitHub', { owner, repo, prNumber });

      // Fetch PR files using GitHub MCP
      const prFiles = await this.fetchPRFiles(owner, repo, prNumber);
      logger.debug('Fetched PR files', { owner, repo, prNumber, fileCount: prFiles.length });

      // Analyze each file in parallel
      const fileReviews: FileReview[] = await Promise.all(
        prFiles.map(file => this.analyzeFile(file.path, file.content))
      );

      // Aggregate results
      const report = this.aggregateResults(
        owner,
        repo,
        prNumber,
        fileReviews,
        Date.now() - startTime
      );

      logger.info('PR review completed successfully', {
        owner,
        repo,
        prNumber,
        score: report.summary.overallScore,
        duration: report.metadata.duration
      });

      return report;
    } catch (error) {
      logger.error('PR review failed', {
        owner,
        repo,
        prNumber,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  /**
   * Fetch changed files from a pull request using GitHub MCP
   */
  private async fetchPRFiles(
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<Array<{ path: string; content: string }>> {
    logger.debug('Fetching PR files from GitHub', { owner, repo, prNumber });

    const options: Options = {
      model: this.model,
      allowedTools: [
        'Task',
        'mcp__github__get_pull_request',
        'mcp__github__get_pull_request_files',
        'mcp__github__get_file_contents'
      ],
      mcpServers: { github: this.mcpServerConfig.github } as any
    };

    try {
      const result = await withRetry(
        () =>
          withTimeout(
            async () => {
              const q = query({
                prompt: `Fetch pull request data using GitHub tools.

Repository: ${owner}/${repo}
Pull Request: #${prNumber}

Please use the GitHub API tools available to you to:
1. Get the pull request details
2. Get all files modified in this PR
3. For each file, retrieve its content from the PR

Format your response as a JSON array. Each element should have:
- "path": the file path
- "content": the full file content

Example format:
[{"path": "src/app.ts", "content": "..."}, {"path": "src/util.ts", "content": "..."}]

IMPORTANT: Your ENTIRE response must be valid JSON starting with [ and ending with ].
If you cannot fetch the files, return an empty array: []`,
                options
              });

              let lastMessage: SDKMessage | undefined;
              for await (const message of q) {
                logger.debug('Received message from GitHub fetch query', {
                  messageType: (message as any)?.type,
                  hasContent: !!(message as any)?.content
                });
                lastMessage = message;
              }
              return lastMessage;
            },
            this.timeout,
            `Failed to fetch PR files for ${owner}/${repo}#${prNumber}`
          ),
        2
      );

      // Log the raw response for debugging
      logger.debug('Raw response from GitHub query', {
        type: typeof result,
        keys: Object.keys(result as any).join(','),
        hasResult: !!(result as any)?.result,
        resultHasContent: !!(result as any)?.result?.content
      });

      // Log the actual text response from Claude if available
      const resultContent = (result as any)?.result?.content;
      if (resultContent && Array.isArray(resultContent)) {
        const textContent = resultContent.find((c: any) => c.type === 'text');
        if (textContent?.text) {
          logger.debug('Claude response text preview', {
            preview: textContent.text.substring(0, 300),
            fullLength: textContent.text.length
          });
        }
      }

      // Parse the response to extract file information
      const files = this.parseFilesFromResponse(result);
      logger.debug('Parsed files from GitHub response', { fileCount: files.length });

      if (files.length === 0) {
        logger.warn('No files found in PR', { owner, repo, prNumber });
      }

      return files;
    } catch (error) {
      logger.error('Error fetching PR files', {
        owner,
        repo,
        prNumber,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      });
      // Return empty array instead of throwing to allow graceful degradation
      return [];
    }
  }

  /**
   * Parse file information from Claude's response
   */
  private parseFilesFromResponse(response: unknown): Array<{ path: string; content: string }> {
    try {
      logger.debug('Parsing response', { responseType: typeof response, hasResult: (response as any)?.result ? 'yes' : 'no' });

      let textToParse: string | null = null;

      // Try to extract JSON from the response
      if (typeof response === 'object' && response !== null) {
        const responseObj = response as any;

        // Check if result is a direct string (new SDK format: { type: 'result', result: '<string>' })
        if (typeof responseObj.result === 'string') {
          textToParse = responseObj.result;
          if (textToParse) {
            logger.debug('Found result as direct string', { textLength: textToParse.length });
          }
        }
        // Check if it has a result property with content array (old format)
        else if (responseObj.result) {
          const resultContent = responseObj.result.content;
          if (resultContent && Array.isArray(resultContent)) {
            // Look for text content in the result
            const textContent = resultContent.find((c: any) => c.type === 'text');
            if (textContent?.text && typeof textContent.text === 'string') {
              textToParse = textContent.text;
              if (textToParse) {
                logger.debug('Found text content in result', { textLength: textToParse.length });
              }
            }
          }
        }

        // Check if it has a content property (it's a message)
        if (!textToParse) {
          const msgContent = responseObj.content;
          if (msgContent && Array.isArray(msgContent)) {
            // Look for text content
            const textContent = msgContent.find((c: any) => c.type === 'text');
            if (textContent?.text) {
              textToParse = textContent.text;
              if (textToParse) {
                logger.debug('Found text content in message', { textLength: textToParse.length });
              }
            }
          }
        }

        // Try to access content as text property (alternative format)
        if (!textToParse) {
          const textProp = responseObj.text;
          if (typeof textProp === 'string') {
            textToParse = textProp;
            logger.debug('Found .text property', { textLength: (textToParse || '').length });
          }
        }

        // If it's already a parsed object/array
        if (!textToParse && Array.isArray(response)) {
          const filtered = (response as any[]).filter(
            (file: any) =>
              file.path &&
              typeof file.path === 'string' &&
              file.content &&
              typeof file.content === 'string'
          );
          logger.debug('Response was already array', { count: filtered.length });
          return filtered;
        }
      }

      // Try parsing the extracted text
      if (textToParse) {
        logger.debug('Attempting to parse text as JSON', { textLength: textToParse.length, preview: textToParse.substring(0, 100) });

        // Try to find and parse JSON array
        const jsonMatch = textToParse.match(/\[[\s\S]*?\]/);
        if (jsonMatch) {
          try {
            const parsed = JSON.parse(jsonMatch[0]);
            if (Array.isArray(parsed)) {
              const filtered = parsed.filter(
                (file: any) =>
                  file.path &&
                  typeof file.path === 'string' &&
                  file.content &&
                  typeof file.content === 'string'
              );
              logger.debug('Successfully parsed files from text', { count: filtered.length, totalInArray: parsed.length });
              return filtered;
            }
          } catch (parseError) {
            logger.debug('JSON parse error', { error: parseError instanceof Error ? parseError.message : String(parseError), attemptedText: jsonMatch[0].substring(0, 200) });
          }
        } else {
          logger.debug('No JSON array found in text', { textPreview: textToParse.substring(0, 200) });
        }
      }

      // If direct parsing fails, log details and return empty array
      logger.debug('Could not parse files from response', {
        responseKeys: Object.keys(response as any).join(','),
        hasParsedText: !!textToParse
      });
      return [];
    } catch (error) {
      logger.debug('Error parsing files from response', {
        error: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }

  /**
   * Analyze a single file with all three agents
   */
  private async analyzeFile(file: string, content: string): Promise<FileReview> {
    logger.debug('Analyzing file', { file });

    // Define subagents for analysis
    const agents: Record<string, AgentDefinition> = {
      'code-quality': codeQualityAnalyzer,
      'test-coverage': testCoverageAnalyzer,
      'refactoring': refactoringSuggester
    };

    // Create options for the query with Task tool and agent delegation
    const options: Options = {
      model: this.model,
      agents,
      allowedTools: [
        'Task',
        'mcp__github__get_pull_request',
        'mcp__github__get_pull_request_files',
        'mcp__github__get_file_contents',
        'mcp__eslint__lint-files'
      ],
      mcpServers: this.mcpServerConfig as any
    };

    try {
      // Run analysis query with timeout and retry
      const result = await withRetry(
        () =>
          withTimeout(
            async () => {
              const q = query({
                prompt: buildFileDelegationPrompt(file, content),
                options
              });

              let lastMessage: SDKMessage | undefined;
              for await (const message of q) {
                lastMessage = message;
              }
              return lastMessage;
            },
            this.timeout,
            `Analysis timeout for ${file}`
          ),
        2
      );

      // Parse results from all three analysis agents using their schemas
      const parsedQuality = this.parseAgentOutput<CodeQualityResult>(result, CodeQualityResultSchema);
      const parsedCoverage = this.parseAgentOutput<TestCoverageResult>(result, TestCoverageResultSchema);
      const parsedRefactoring = this.parseAgentOutput<RefactoringSuggestion>(result, RefactoringSuggestionSchema);

      logger.debug('File analysis complete', {
        file,
        qualityScore: parsedQuality?.overallScore || 0
      });

      return {
        file,
        codeQuality: parsedQuality || {
          file,
          issues: [],
          overallScore: 0,
          summary: 'Analysis failed'
        },
        testCoverage: parsedCoverage || {
          file,
          hasTests: false,
          testFiles: [],
          untestedPaths: [],
          coverageEstimate: 0,
          summary: 'Analysis failed'
        },
        refactorings: parsedRefactoring || {
          file,
          suggestions: [],
          summary: 'Analysis failed'
        }
      };
    } catch (error) {
      logger.debug('File analysis error', { file, error: error instanceof Error ? error.message : String(error) });

      return {
        file,
        codeQuality: {
          file,
          issues: [],
          overallScore: 0,
          summary: 'Analysis error'
        },
        testCoverage: {
          file,
          hasTests: false,
          testFiles: [],
          untestedPaths: [],
          coverageEstimate: 0,
          summary: 'Analysis error'
        },
        refactorings: {
          file,
          suggestions: [],
          summary: 'Analysis error'
        }
      };
    }
  }

  /**
   * Parse and validate agent output from SDK messages using Zod schemas
   */
  private parseAgentOutput<T>(
    output: unknown,
    schema: any
  ): T | null {
    try {
      // Extract text from the SDK message
      let textContent: string | null = null;

      if (typeof output === 'object' && output !== null) {
        const responseObj = output as any;

        // Check if result is a direct string (new SDK format: { type: 'result', result: '<string>' })
        if (typeof responseObj.result === 'string') {
          textContent = responseObj.result;
        }
        // Try to extract text from result.content
        else if (responseObj.result?.content && Array.isArray(responseObj.result.content)) {
          const textBlock = responseObj.result.content.find((c: any) => c.type === 'text');
          if (textBlock?.text) {
            textContent = textBlock.text;
          }
        }

        // Try to extract text from content array
        if (!textContent && responseObj.content && Array.isArray(responseObj.content)) {
          const textBlock = responseObj.content.find((c: any) => c.type === 'text');
          if (textBlock?.text) {
            textContent = textBlock.text;
          }
        }

        // Try to extract text from .text property
        if (!textContent && typeof responseObj.text === 'string') {
          textContent = responseObj.text;
        }
      }

      // If we have text content, try to parse JSON from it
      if (textContent) {
        // Try to find JSON in the text
        const jsonMatch = textContent.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
        if (jsonMatch) {
          try {
            const parsed = JSON.parse(jsonMatch[0]);
            // Validate with the provided schema
            const result = schema.safeParse(parsed);
            if (result.success) {
              return result.data as T;
            } else {
              logger.debug('Schema validation failed', {
                errors: result.error.errors
              });
            }
          } catch (parseError) {
            logger.debug('JSON parse error', {
              error: parseError instanceof Error ? parseError.message : String(parseError)
            });
          }
        }
      }

      return null;
    } catch (error) {
      logger.debug('Error parsing agent output', {
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  }

  /**
   * Aggregate results from all file reviews into a comprehensive report
   */
  private aggregateResults(
    owner: string,
    repo: string,
    prNumber: number,
    fileReviews: FileReview[],
    duration: number
  ): ReviewReport {
    // Calculate summary statistics
    const totalFiles = fileReviews.length;
    const overallScore =
      fileReviews.length > 0
        ? Math.round(
            fileReviews.reduce((sum, r) => sum + r.codeQuality.overallScore, 0) /
              fileReviews.length
          )
        : 0;

    const criticalIssues = fileReviews.reduce(
      (count, r) =>
        count +
        r.codeQuality.issues.filter(i => i.severity === 'critical').length,
      0
    );

    const highPriorityTests = fileReviews.reduce(
      (count, r) =>
        count +
        r.testCoverage.untestedPaths.filter(p => p.priority === 'high').length,
      0
    );

    const refactoringOpportunities = fileReviews.reduce(
      (count, r) => count + r.refactorings.suggestions.length,
      0
    );

    // Build top recommendations
    const recommendations = this.buildRecommendations(fileReviews);

    // Build the final report
    const report: ReviewReport = {
      pullRequest: { owner, repo, number: prNumber },
      fileReviews,
      summary: {
        totalFiles,
        overallScore,
        criticalIssues,
        highPriorityTests,
        refactoringOpportunities
      },
      recommendations,
      metadata: {
        analyzedAt: new Date().toISOString(),
        duration,
        agentVersions: {
          orchestrator: '1.0.0',
          codeQuality: '1.0.0',
          testCoverage: '1.0.0',
          refactoring: '1.0.0'
        }
      }
    };

    return ReviewReportSchema.parse(report);
  }

  /**
   * Build top recommendations from all analyses
   */
  private buildRecommendations(
    fileReviews: FileReview[]
  ): ReviewReport['recommendations'] {
    const recommendations: ReviewReport['recommendations'] = [];

    // Add critical code quality issues
    const criticalQualityIssues = fileReviews
      .flatMap(r =>
        r.codeQuality.issues
          .filter(i => i.severity === 'critical')
          .map(i => ({
            priority: 'critical' as const,
            category: i.category,
            description: i.description,
            files: [r.file]
          }))
      )
      .slice(0, 3);

    recommendations.push(...criticalQualityIssues);

    // Add high-priority test gaps
    const highPriorityTestGaps = fileReviews
      .flatMap(r =>
        r.testCoverage.untestedPaths
          .filter(p => p.priority === 'high')
          .map(p => ({
            priority: 'high' as const,
            category: 'missing-tests',
            description: `Missing test for ${p.location}: ${p.reasoning}`,
            files: [r.file]
          }))
      )
      .slice(0, 2);

    recommendations.push(...highPriorityTestGaps);

    // Add high-impact refactoring opportunities
    const highImpactRefactorings = fileReviews
      .flatMap(r =>
        r.refactorings.suggestions
          .filter(s => s.impact === 'high')
          .map(s => ({
            priority: 'medium' as const,
            category: `refactoring-${s.type}`,
            description: s.description,
            files: [r.file]
          }))
      )
      .slice(0, 2);

    recommendations.push(...highImpactRefactorings);

    return recommendations;
  }
}