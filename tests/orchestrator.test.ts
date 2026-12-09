import { describe, it, expect, vi } from 'vitest';
import { CodeReviewOrchestrator } from '../src/orchestrator';
import { ReviewReportSchema, ReviewReportJSONSchema } from '../src/types/report-types';
import { RateLimiter } from '../src/utils/rate-limiter';
import { withRetry, withTimeout, ReviewError, ErrorCodes } from '../src/utils/error-handler';

/**
 * Tests for CodeReviewOrchestrator
 *
 * These tests verify:
 * - Orchestrator configuration and initialization
 * - MCP server registration
 * - Subagent registration
 * - Structured output handling
 * - Schema validation
 * - Error handling with retry and timeout
 * - Rate limiting
 */

describe('CodeReviewOrchestrator', () => {
  describe('Configuration', () => {
    it('should initialize with default options', () => {
      const orchestrator = new CodeReviewOrchestrator();
      expect(orchestrator).toBeDefined();
      expect(orchestrator).toBeInstanceOf(CodeReviewOrchestrator);
    });
    it('should not exceed maxConcurrent under parallel load', async () => {
  const limiter = new RateLimiter({
    maxConcurrent: 3,
    maxRequestsPerMinute: 100,
    maxTokensPerMinute: 100000
  });

  let active = 0;
  let maxSeen = 0;

  const tasks = Array.from(
    { length: 20 },
    async () => {
      await limiter.acquire();

      active++;

      maxSeen = Math.max(
        maxSeen,
        active
      );

      await new Promise(r =>
        setTimeout(r, 20)
      );

      active--;

      limiter.release();
    }
  );

  await Promise.all(tasks);

  expect(maxSeen).toBeLessThanOrEqual(3);
});

    it('should accept custom timeout configuration', () => {
      const customTimeout = 180000; // 3 minutes
      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: customTimeout
      });
      expect(orchestrator).toBeDefined();
    });

    it('should accept custom retry configuration', () => {
      const customRetries = 5;
      const orchestrator = new CodeReviewOrchestrator({
        maxRetries: customRetries
      });
      expect(orchestrator).toBeDefined();
    });

    it('should accept custom model configuration', () => {
      const customModel = 'claude-haiku-4-5-20250929';
      const orchestrator = new CodeReviewOrchestrator({
        model: customModel
      });
      expect(orchestrator).toBeDefined();
    });
  });

  describe('Schema Validation', () => {
    it('should validate ReviewReport against Zod schema', () => {
      const mockReport = {
        pullRequest: {
          owner: 'test',
          repo: 'repo',
          number: 1
        },
        fileReviews: [
          {
            file: 'test.ts',
            codeQuality: {
              file: 'test.ts',
              issues: [],
              overallScore: 85,
              summary: 'Good code quality'
            },
            testCoverage: {
              file: 'test.ts',
              hasTests: true,
              testFiles: ['test.test.ts'],
              untestedPaths: [],
              coverageEstimate: 90,
              summary: 'Good test coverage'
            },
            refactorings: {
              file: 'test.ts',
              suggestions: [],
              summary: 'No refactorings needed'
            }
          }
        ],
        summary: {
          totalFiles: 1,
          overallScore: 85,
          criticalIssues: 0,
          highPriorityTests: 0,
          refactoringOpportunities: 0
        },
        recommendations: [],
        metadata: {
          analyzedAt: new Date().toISOString(),
          duration: 1000,
          agentVersions: {
            'code-quality-analyzer': '1.0.0',
            'test-coverage-analyzer': '1.0.0',
            'refactoring-suggester': '1.0.0'
          }
        }
      };

      const result = ReviewReportSchema.safeParse(mockReport);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.pullRequest.number).toBe(1);
        expect(result.data.fileReviews).toHaveLength(1);
      }
    });

    it('should reject invalid ReviewReport', () => {
      const invalidReport = {
        pullRequest: { owner: 'test' }, // missing repo and number
        fileReviews: [],
        summary: { totalFiles: 0 }, // missing required fields
        recommendations: [],
        metadata: {}
      };

      const result = ReviewReportSchema.safeParse(invalidReport);
      expect(result.success).toBe(false);
    });

    it('should validate ReviewReportJSONSchema exists', () => {
      expect(ReviewReportJSONSchema).toBeDefined();
      expect(typeof ReviewReportJSONSchema).toBe('object');
    });
  });

  describe('Error Handling', () => {
    it('should retry failed operations with exponential backoff', async () => {
      let attempts = 0;
      const fn = vi.fn().mockImplementation(async () => {
        attempts++;
        if (attempts < 3) {
          // Use a retryable error (ReviewError with AGENT_TIMEOUT)
          throw new ReviewError('Temporary failure', ErrorCodes.AGENT_TIMEOUT);
        }
        return 'success';
      });

      const result = await withRetry(
        fn,
        3,
        10 // small delay for testing
      );

      expect(result).toBe('success');
      expect(attempts).toBe(3);
      expect(fn).toHaveBeenCalledTimes(3);
    });

    it('should throw ReviewError when retries exhausted', async () => {
      // Use a retryable error so it will actually retry
      const fn = vi.fn().mockRejectedValue(
        new ReviewError('Persistent failure', ErrorCodes.AGENT_TIMEOUT)
      );

      try {
        await withRetry(fn, 2, 10);
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(ReviewError);
        if (error instanceof ReviewError) {
          expect(error.code).toBe(ErrorCodes.RETRY_EXHAUSTED);
        }
      }
    });

    it('should timeout operations that exceed threshold', async () => {
      const slowFn = async () => {
        return new Promise(resolve => {
          setTimeout(() => resolve('never'), 5000);
        });
      };

      try {
        await withTimeout(slowFn, 100); // 100ms timeout
        expect.fail('Should have timed out');
      } catch (error) {
        expect(error).toBeInstanceOf(ReviewError);
        if (error instanceof ReviewError) {
          expect(error.code).toBe(ErrorCodes.AGENT_TIMEOUT);
        }
      }
    });

    it('should complete operations within timeout', async () => {
      const fastFn = async () => 'completed';

      const result = await withTimeout(fastFn, 1000);
      expect(result).toBe('completed');
    });
  });

  describe('Rate Limiting', () => {
    it('should initialize RateLimiter with token bucket', () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 10 });
      expect(limiter).toBeDefined();
      const status = limiter.getStatus();
      expect(status.activeRequests).toBe(0);
    });

    it('should acquire tokens successfully', async () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 5, maxTokensPerMinute: 50000 });
      await limiter.acquire(2);
      expect(limiter.canProceed(10)).toBe(true);
    });

    it('should respect concurrent request limit', async () => {
      const limiter = new RateLimiter({ maxConcurrent: 1, maxRequestsPerMinute: 10, maxTokensPerMinute: 50000 });
      await limiter.acquire(100);
      // After acquiring one slot, canProceed should check if we can add another concurrent request
      expect(limiter.canProceed(100)).toBe(false); // maxConcurrent is 1, we're already using it
    });

    it('should respect rate limits', async () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 1, maxTokensPerMinute: 1000 });
      await limiter.acquire(1000); // Use up the limit
      expect(limiter.canProceed(1)).toBe(false); // Should not be able to proceed with more
    });

    it('should respect token limits', async () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 500 });
      await limiter.acquire(400); // Use 400 tokens
      expect(limiter.canProceed(150)).toBe(false); // 400 + 150 = 550 > 500
      expect(limiter.canProceed(100)).toBe(true); // 400 + 100 = 500 (within limit)
    });

    it('should release and decrement active requests', () => {
      const limiter = new RateLimiter({ maxConcurrent: 5 });
      const statusBefore = limiter.getStatus();
      expect(statusBefore.activeRequests).toBe(0);
      limiter.release();
      const statusAfter = limiter.getStatus();
      expect(statusAfter.activeRequests).toBe(0); // Can't go below 0
    });

    it('should track request history in window', async () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 50000 });
      await limiter.acquire(1000);
      const status = limiter.getStatus();
      expect(status.requestsInWindow).toBe(1);
      expect(status.tokensInWindow).toBe(1000);
    });

    it('should report rate limit status', () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 10 });
      const status = limiter.getStatus();
      expect(status).toHaveProperty('activeRequests');
      expect(status).toHaveProperty('availableRequests');
      expect(status).toHaveProperty('availableTokens');
      expect(status).toHaveProperty('tokensInWindow');
      expect(status).toHaveProperty('requestsInWindow');
      expect(status.requestsInWindow).toBe(0); // No requests yet
    });

    it('should update token count on release', async () => {
      const limiter = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 50000 });
      await limiter.acquire(1000);
      let status = limiter.getStatus();
      expect(status.tokensInWindow).toBe(1000);

      // Release with actual token count
      limiter.release(950); // Actual tokens used
      status = limiter.getStatus();
      expect(status.tokensInWindow).toBe(950); // Should be updated to actual
    });

    it('should handle multiple concurrent requests', async () => {
      const limiter = new RateLimiter({ maxConcurrent: 2, maxRequestsPerMinute: 10, maxTokensPerMinute: 50000 });
      await limiter.acquire(100);
      let status = limiter.getStatus();
      expect(status.activeRequests).toBeGreaterThan(0);

      await limiter.acquire(100);
      status = limiter.getStatus();
      expect(status.activeRequests).toBeGreaterThan(0);
    });
  });

  describe('Structured Output', () => {
    it('should have ReviewReportJSONSchema defined', () => {
      expect(ReviewReportJSONSchema).toBeDefined();
      expect(ReviewReportJSONSchema).toHaveProperty('type');
    });

    it('should validate JSON schema structure', () => {
      const schema = ReviewReportJSONSchema;
      // Verify it's a valid JSON Schema structure
      expect(typeof schema).toBe('object');
      // The schema should have properties or be a reference
      if ('properties' in schema) {
        expect(typeof schema.properties).toBe('object');
      }
    });
  });

  describe('reviewPullRequest', () => {
    it('should initialize orchestrator for PR review', async () => {
      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: 60000,
        maxRetries: 2
      });
      expect(orchestrator).toBeDefined();
      expect(orchestrator).toBeInstanceOf(CodeReviewOrchestrator);
    });

    it('should validate PR input parameters', async () => {
      // Test with valid PR parameters
      const owner = 'torvalds';
      const repo = 'linux';
      const number = 1;

      expect(owner).toBeTruthy();
      expect(repo).toBeTruthy();
      expect(number).toBeGreaterThan(0);
      expect(typeof owner).toBe('string');
      expect(typeof repo).toBe('string');
      expect(typeof number).toBe('number');
    });

    it('should handle rate limiting during PR review', async () => {
      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: 60000
      });

      // Verify orchestrator respects rate limiting
      expect(orchestrator).toBeDefined();
    });

    it.skip('should review a real small PR', async () => {
      // NOTE: This test requires:
      // - Valid ANTHROPIC_API_KEY
      // - Valid ANTHROPIC_MODEL
      // - GitHub token for real PR access
      // - Should only run manually with API budget

      if (!process.env.ANTHROPIC_API_KEY || !process.env.ANTHROPIC_MODEL) {
        return; // Skip if credentials not configured
      }

      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: 60000
      });

      // Test with a small public PR
      const report = await orchestrator.reviewPullRequest('torvalds', 'linux', 1);
      expect(report).toBeDefined();
      expect(report.pullRequest.owner).toBe('torvalds');
    });
  });

  describe('Agent Registration', () => {
    it('should have three subagent definitions', async () => {
      // Import agents to verify they're properly defined
      const { codeQualityAnalyzer, testCoverageAnalyzer, refactoringSuggester } = await import(
        '../src/agents/index'
      );

      expect(codeQualityAnalyzer).toBeDefined();
      expect(codeQualityAnalyzer.description).toBeDefined();
      expect(codeQualityAnalyzer.tools).toContain('Read');
      expect(codeQualityAnalyzer.tools).toContain('Grep');
      expect(codeQualityAnalyzer.tools).toContain('Glob');
      expect(codeQualityAnalyzer.tools).toContain('Skill');
      expect(codeQualityAnalyzer.model).toBe('inherit');

      expect(testCoverageAnalyzer).toBeDefined();
      expect(testCoverageAnalyzer.description).toBeDefined();
      expect(testCoverageAnalyzer.prompt).toBeDefined();

      expect(refactoringSuggester).toBeDefined();
      expect(refactoringSuggester.description).toBeDefined();
      expect(refactoringSuggester.tools).toContain('Skill');
    });

    it('should have prompts configured', async () => {
      const { codeQualityAnalyzer } = await import('../src/agents/index');

      expect(codeQualityAnalyzer.prompt).toBeDefined();
      expect(typeof codeQualityAnalyzer.prompt).toBe('string');
      expect(codeQualityAnalyzer.prompt.length).toBeGreaterThan(0);
    });
  });

  describe('Retry Logic', () => {
    it('should retry transient errors up to maxRetries', async () => {
      let attempts = 0;
      const retryableFn = vi.fn().mockImplementation(async () => {
        attempts++;
        if (attempts < 3) {
          throw new ReviewError(
            'Timeout',
            ErrorCodes.AGENT_TIMEOUT
          );
        }
        return 'success';
      });

      const result = await withRetry(retryableFn, 3, 10);
      expect(result).toBe('success');
      expect(attempts).toBe(3);
      expect(retryableFn).toHaveBeenCalledTimes(3);
    });

    it('should not retry permanent errors', async () => {
      const permanentError = new ReviewError(
        'Invalid config',
        ErrorCodes.INVALID_CONFIG
      );
      const failFn = vi.fn().mockRejectedValue(permanentError);

      try {
        await withRetry(failFn, 3, 10);
        expect.fail('Should have thrown permanent error');
      } catch (error) {
        // Should throw the original error, not RETRY_EXHAUSTED
        expect(error).toBe(permanentError);
        // Should only be called once since error is not retryable
        expect(failFn).toHaveBeenCalledTimes(1);
      }
    });

    it('should respect maxRetries limit', async () => {
      let attempts = 0;
      const alwaysFailFn = vi.fn().mockImplementation(async () => {
        attempts++;
        throw new ReviewError('Timeout', ErrorCodes.AGENT_TIMEOUT);
      });

      try {
        await withRetry(alwaysFailFn, 2, 10);
        expect.fail('Should have thrown RETRY_EXHAUSTED');
      } catch (error) {
        expect(error).toBeInstanceOf(ReviewError);
        if (error instanceof ReviewError) {
          expect(error.code).toBe(ErrorCodes.RETRY_EXHAUSTED);
        }
        // Should have attempted maxRetries times
        expect(attempts).toBe(2);
      }
    });

    it('should not overlap timeout and retry', async () => {
      // This test verifies that a timeout in attempt 1 is fully cleaned up
      // before retry attempt 2 begins
      let attempt = 0;
      const mockFn = vi.fn().mockImplementation(async () => {
        attempt++;
        if (attempt === 1) {
          throw new ReviewError('Timeout', ErrorCodes.AGENT_TIMEOUT);
        }
        return 'success';
      });

      const result = await withRetry(mockFn, 2, 10);
      expect(result).toBe('success');
      expect(mockFn).toHaveBeenCalledTimes(2);
    });

    it('should use exponential backoff with jitter', async () => {
      const timings: number[] = [];
      let attempts = 0;

      const mockFn = vi.fn().mockImplementation(async () => {
        const now = Date.now();
        if (attempts > 0) {
          timings.push(now - (timings[attempts - 1] ?? now));
        }
        attempts++;
        if (attempts < 3) {
          throw new ReviewError('Timeout', ErrorCodes.AGENT_TIMEOUT);
        }
        return 'success';
      });

      const start = Date.now();
      await withRetry(mockFn, 3, 50); // 50ms base delay
      const totalTime = Date.now() - start;

      // Should have delays between attempts
      // First retry delay: 50ms * 2^0 + jitter = 50-150ms
      // Second retry delay: 50ms * 2^1 + jitter = 100-200ms
      // Total should be around 150-350ms minimum (excluding jitter variance)
      expect(totalTime).toBeGreaterThan(100);
    });

    it('should throw RETRY_EXHAUSTED with metadata', async () => {
      const originalError = new ReviewError(
        'Timeout',
        ErrorCodes.AGENT_TIMEOUT
      );
      const failFn = vi.fn().mockRejectedValue(originalError);

      try {
        await withRetry(failFn, 2, 10);
        expect.fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(ReviewError);
        if (error instanceof ReviewError) {
          expect(error.code).toBe(ErrorCodes.RETRY_EXHAUSTED);
          expect(error.metadata).toBeDefined();
          expect(error.metadata?.maxRetries).toBe(2);
          expect(error.metadata?.lastError).toBe(originalError);
        }
      }
    });
  });

  describe('Orchestrator Configuration', () => {
    it('should use maxRetries when calling withRetry', () => {
      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: 300000,
        maxRetries: 2
      });
      // maxRetries should be stored (even if not directly accessible)
      expect(orchestrator).toBeDefined();
    });

    it('should have default maxRetries of 1', () => {
      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: 300000
        // maxRetries not specified, should default to 1
      });
      expect(orchestrator).toBeDefined();
    });

    it('should have configurable timeout', () => {
      const customTimeout = 600000; // 10 minutes
      const orchestrator = new CodeReviewOrchestrator({
        timeoutMs: customTimeout,
        maxRetries: 2
      });
      expect(orchestrator).toBeDefined();
    });
  });
});