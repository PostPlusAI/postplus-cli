import assert from 'node:assert/strict';
import test from 'node:test';
import { runAccountCommand } from './account-commands.js';
import { runAdsCommand } from './ads-commands.js';
import { runBoardsCommand } from './boards-commands.js';
import { runBrandCommand } from './brand-commands.js';
import { runRunsCommand } from './hosted-account-commands.js';
import { runHostedDomainCommand } from './hosted-domain-commands.js';

test('nested hosted help returns before authentication, requests, input reads, or local mutations', async () => {
  const originalFetch = globalThis.fetch;
  const originalWrite = process.stdout.write;
  let output = '';
  globalThis.fetch = async () => { throw new Error('Help attempted a network request'); };
  process.stdout.write = ((chunk: string | Uint8Array) => { output += chunk.toString(); return true; }) as typeof process.stdout.write;
  try {
    for (const flag of ['--help', '-h']) {
      const commands: Array<() => Promise<unknown>> = [
        () => runAccountCommand([flag]),
        ...['search', 'similar', 'show', 'taxonomy', 'stats'].map(command => () => runAdsCommand([command, flag])),
        ...['list', 'create', 'show', 'add', 'remove'].map(command => () => runBoardsCommand([command, flag])),
        ...['preview', 'list', 'show', 'save'].map(command => () => runBrandCommand([command, flag])),
        ...['list', 'show'].map(command => () => runRunsCommand([command, flag])),
        () => runHostedDomainCommand('media', ['schema', flag]),
        () => runHostedDomainCommand('media', ['poll', '--resume-from', '/nonexistent/help-checkpoint', flag]),
        () => runHostedDomainCommand('media', ['estimate', flag]),
        () => runHostedDomainCommand('media', ['generate-image', flag]),
        () => runHostedDomainCommand('media', ['generate-video', flag]),
        () => runHostedDomainCommand('media', ['upload', flag]),
        () => runHostedDomainCommand('media', ['download', flag]),
      ];
      for (const command of commands) {
        output = '';
        assert.equal(await command(), 0);
        assert.match(output, /Usage:/);
      }
    }
    await assert.rejects(runHostedDomainCommand('media', ['generate-image', 'not-a-real-endpoint', '--help']), /Unknown/);
    await assert.rejects(runHostedDomainCommand('media', ['generate-video', 'not-a-real-endpoint', '--help']), /Unknown/);
  } finally {
    globalThis.fetch = originalFetch;
    process.stdout.write = originalWrite;
  }
});
