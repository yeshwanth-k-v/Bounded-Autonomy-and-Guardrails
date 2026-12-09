import { query } from '@anthropic-ai/claude-agent-sdk';

(async () => {
  try {
    for await (const r of query({
      prompt: 'Say hello',
      options: {
        model: process.env.ANTHROPIC_MODEL!
      }
    })) {
      console.log(r);
    }
  } catch (e) {
    console.error(e);
  }
})();
