
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { Options } from '@anthropic-ai/claude-agent-sdk';

import {
  ReviewReport,
  ReviewReportSchema,
  ReviewReportJSONSchema
} from './types/report-types';

import { buildOrchestratorPrompt } from './prompts/index';

import {
  codeQualityAnalyzer,
  testCoverageAnalyzer,
  refactoringSuggester
} from './agents/index';

import {
  withTimeout,
  withRetry,
  ReviewError,
  ErrorCodes
} from './utils/error-handler';

import { logger } from './utils/logger';
import { mcpServersConfig } from './config/mcp.config';

/**
 * Orchestrator configuration options
 */
export interface OrchestratorOptions {
  timeoutMs?: number;
  maxRetries?: number;
  model?: string;
}

/**
 * Main Code Review Orchestrator
 *
 * Coordinates subagents to analyze pull requests
 * and generate comprehensive review reports.
 */
export class CodeReviewOrchestrator {
  private timeoutMs: number;
  private maxRetries: number;
  private model: string;

  constructor(options: OrchestratorOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 600000; // 10 minutes - increased for GitHub API calls and analysis
    this.maxRetries = options.maxRetries ?? 3; // Increased for more robust handling
    this.model =
      options.model ||
      process.env.ANTHROPIC_MODEL ||
      'claude-sonnet-4-5-20250929';
  }

  /**
   * Review a pull request using parallel subagent analysis
   */
  async reviewPullRequest(
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<ReviewReport> {
    const startTime = Date.now();

    try {
      logger.info(
        `Starting review for ${owner}/${repo}#${prNumber}`
      );

      const orchestratorPrompt = buildOrchestratorPrompt(owner, repo, prNumber);
      logger.info(`Orchestrator prompt: ${orchestratorPrompt.substring(0, 100)}...`);

      // Apply retry logic with exponential backoff for transient failures
      const report = await withRetry(
        () => this.executeOrchestratorQuery(
          owner,
          repo,
          prNumber,
          orchestratorPrompt
        ),
        this.maxRetries,
        5000 // 5 second base delay for exponential backoff
      );

      const duration = Date.now() - startTime;

      logger.info(`Review completed in ${duration}ms`);

      return report;

    } catch (error) {
      logger.error('Orchestrator error:', error);
      throw error;
    }
  }

  /**
   * Execute the orchestrator query with timeout protection and AbortController
   */

private async executeOrchestratorQuery(
  owner: string,
  repo: string,
  prNumber: number,
  prompt: string
): Promise<ReviewReport> {
  // Create AbortController for this query attempt
  // When timeout fires, it will abort the SDK query to prevent resource waste
  const abortController = new AbortController();

  return withTimeout(
    async () => {
      const sdkOptions: Options = {
        model: this.model,
        cwd: process.env.PROJECT_ROOT || process.cwd(),
        settingSources: ['project'],

        tools: [
          'Task',
          'Read',
          'Grep',
          'Glob',
          'Skill'
        ],

        mcpServers: {
  github: mcpServersConfig.github
},

        agents: {
          'code-quality-analyzer': codeQualityAnalyzer,
          'test-coverage-analyzer': testCoverageAnalyzer,
          'refactoring-suggester': refactoringSuggester
        },

        allowedTools: [
          'Task',
          'Read',
          'Grep',
          'Glob',
          'Skill',
          'mcp__github__get_pull_request',
          'mcp__github__get_pull_request_files',
          'mcp__eslint__lint_file',
          'mcp__eslint__lint_text',
          'mcp__eslint__get_eslint_config'
        ],

        // Use SDK's structured output with zod-to-json-schema
        // This ensures the response is guaranteed valid JSON matching ReviewReport schema
        // No fallback regex extraction needed - SDK handles serialization
        outputFormat: {
          type: 'json_schema',
          schema: ReviewReportJSONSchema
        },

        // AbortController for query cancellation on timeout
        abortController
      };

      let structuredOutput: unknown = null;
      let resultMessage = '';

      logger.info(
        `Starting review for ${owner}/${repo} PR #${prNumber}`
      );

      logger.info(`SDK Options - Model: ${sdkOptions.model}, Agents: ${Object.keys(sdkOptions.agents || {}).join(', ')}, MCP Servers: ${Object.keys(sdkOptions.mcpServers || {}).join(', ')}`);

      try {
        for await (
          const result of query({
            prompt,
            options: sdkOptions
          })
        ) {
          if (result.type === 'assistant') {
            for (const block of result.message.content) {
              if (block.type === 'text') {
                resultMessage += block.text + '\n';
              }
            }

            logger.debug('Received assistant message');
          }

          if (result.type === 'result') {
            logger.info(`Result received - subtype: ${result.subtype}, is_error: ${result.is_error}`);

            if (
              result.subtype !== 'success' ||
              result.is_error
            ) {
              const errors =
                'errors' in result ? result.errors : [];

              throw new ReviewError(
                `Claude SDK execution failed: ${result.subtype}`,
                ErrorCodes.STRUCTURED_OUTPUT_FAILED,
                { errors }
              );
            }

            structuredOutput =
              result.structured_output ?? null;

            if (!structuredOutput && result.result) {
              resultMessage += result.result;
            }

            logger.info(
              `SDK completed in ${result.duration_ms}ms`
            );

            if (structuredOutput) {
              logger.info(`Structured output received - fileReviews count: ${(structuredOutput as any)?.fileReviews?.length || 0}`);
              logger.debug(`Structured output: ${JSON.stringify(structuredOutput).substring(0, 500)}`);
            }
          }
        }
      } finally {
        // Ensure abort signal is sent to SDK, triggering cleanup
        // This is critical for cancellation if timeout or other error occurred
        abortController.abort();
      }

      if (!structuredOutput) {
        throw new ReviewError(
          'No structured output received from orchestrator. Ensure outputFormat is properly configured and the model supports structured outputs.',
          ErrorCodes.STRUCTURED_OUTPUT_FAILED,
          { resultMessage }
        );
      }

      // Validate the generated report.
      const validated =
        ReviewReportSchema.safeParse(structuredOutput);

      if (!validated.success) {
        throw new ReviewError(
          'Invalid review report structure',
          ErrorCodes.STRUCTURED_OUTPUT_FAILED,
          {
            validationErrors: validated.error.issues
          }
        );
      }

      logger.info('Review report validated successfully');

      return validated.data;
    },
    this.timeoutMs,
    'Code review orchestrator timed out'
  );
}
}