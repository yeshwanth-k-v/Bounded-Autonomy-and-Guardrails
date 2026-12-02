import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { CodeReviewOrchestrator } from './orchestrator';
import { ReportGenerator } from './utils/report-generator';
import { logger, logReviewStart, logReviewComplete, logReviewError } from './utils/logger';

// Load environment variables
dotenv.config();

/**
 * Main entry point for the Claude Multi-Agent Code Review System
 * Usage: npm run dev <owner> <repo> <pr-number>
 */
async function main() {
  const [owner, repo, prStr] = process.argv.slice(2);

  // Validate command line arguments
  if (!owner || !repo || !prStr) {
    console.error('❌ Missing required arguments');
    console.error('Usage: npm run dev <owner> <repo> <pr-number>');
    console.error('Example: npm run dev facebook react 12345');
    process.exit(1);
  }

  const prNumber = parseInt(prStr, 10);
  if (isNaN(prNumber) || prNumber <= 0) {
    console.error('❌ Invalid PR number. Must be a positive integer.');
    process.exit(1);
  }

  // Validate authentication
  const hasAnthropicKey = !!process.env.ANTHROPIC_API_KEY;
  const hasAwsCredentials =
    !!process.env.AWS_ACCESS_KEY_ID && !!process.env.AWS_SECRET_ACCESS_KEY;

  if (!hasAnthropicKey && !hasAwsCredentials) {
    console.error('❌ No authentication configured');
    console.error('\nPlease set ONE of the following:');
    console.error('  Option 1: Anthropic API');
    console.error('    export ANTHROPIC_API_KEY="sk-ant-..."');
    console.error('  Option 2: AWS Bedrock');
    console.error('    export AWS_ACCESS_KEY_ID="..."');
    console.error('    export AWS_SECRET_ACCESS_KEY="..."');
    console.error('    export AWS_REGION="us-east-1"');
    process.exit(1);
  }

  if (hasAwsCredentials && !process.env.AWS_REGION) {
    console.error('❌ AWS_REGION is required when using AWS Bedrock');
    process.exit(1);
  }

  // Validate model configuration
  if (!process.env.ANTHROPIC_MODEL) {
    console.error('❌ ANTHROPIC_MODEL environment variable is required');
    console.error('\nSet one of:');
    console.error('  For Anthropic API: claude-sonnet-4-5-20250929');
    console.error('  For AWS Bedrock: us.anthropic.claude-sonnet-4-5-20250929-v1:0');
    process.exit(1);
  }

  // Log authentication method
  if (hasAwsCredentials) {
    console.log('🔐 Using AWS Bedrock authentication');
  } else {
    console.log('🔐 Using Anthropic API authentication');
  }

  console.log(`📝 Reviewing ${owner}/${repo} PR #${prNumber}`);

  try {
    logReviewStart(owner, repo, prNumber);
    const startTime = Date.now();

    // Create orchestrator and run review
    const orchestrator = new CodeReviewOrchestrator({
      model: process.env.ANTHROPIC_MODEL
    });

    const report = await orchestrator.reviewPullRequest(owner, repo, prNumber);

    const duration = Date.now() - startTime;
    logReviewComplete(owner, repo, prNumber, report.summary.overallScore, duration);

    // Generate reports
    const reportGenerator = new ReportGenerator();
    const markdownReport = reportGenerator.generateMarkdownReport(report);
    const htmlReport = reportGenerator.generateHTMLReport(report);
    const jsonReport = reportGenerator.generateJSONReport(report);

    // Create reports directory if it doesn't exist
    const reportsDir = path.join(process.cwd(), 'reports');
    if (!fs.existsSync(reportsDir)) {
      fs.mkdirSync(reportsDir, { recursive: true });
    }

    // Generate filename with timestamp
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const filename = `${owner}-${repo}-${prNumber}-${timestamp}`;

    // Save reports
    const mdPath = path.join(reportsDir, `${filename}.md`);
    const htmlPath = path.join(reportsDir, `${filename}.html`);
    const jsonPath = path.join(reportsDir, `${filename}.json`);

    fs.writeFileSync(mdPath, markdownReport);
    fs.writeFileSync(htmlPath, htmlReport);
    fs.writeFileSync(jsonPath, jsonReport);

    console.log('\n✅ Review Complete!');
    console.log(`\n📊 Summary:`);
    console.log(`  Overall Score: ${report.summary.overallScore}/100`);
    console.log(`  Files Reviewed: ${report.summary.totalFiles}`);
    console.log(`  Critical Issues: ${report.summary.criticalIssues}`);
    console.log(`  Missing Tests: ${report.summary.highPriorityTests}`);
    console.log(`  Refactoring Opportunities: ${report.summary.refactoringOpportunities}`);

    console.log(`\n📄 Reports saved:`);
    console.log(`  Markdown: ${mdPath}`);
    console.log(`  HTML:     ${htmlPath}`);
    console.log(`  JSON:     ${jsonPath}`);

    console.log(`\n⏱️  Duration: ${(duration / 1000).toFixed(2)}s`);
  } catch (error) {
    logReviewError(owner, repo, prNumber, error instanceof Error ? error : new Error(String(error)));
    console.error('\n❌ Review failed:');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

main();