import { describe, expect, it } from 'vitest';
import { eventPreview, normalizeTerminalText, parseCommand, stateTone } from '../src/tui/helpers.js';

describe('tui helpers', () => {
  it('parses slash commands and free-form messages', () => {
    expect(parseCommand('/open proj_123')).toEqual({ name: 'open', args: ['proj_123'], raw: '/open proj_123' });
    expect(parseCommand('hello world')).toEqual({ name: 'message', args: ['hello world'], raw: 'hello world' });
    expect(parseCommand('  /help  ')).toEqual({ name: 'help', args: [], raw: '/help' });
    expect(parseCommand('   ')).toBeNull();
  });

  it('normalizes carriage-return progress output', () => {
    expect(normalizeTerminalText('10%\r50%\r100%\naccuracy=0.81\n')).toBe('100%\naccuracy=0.81');
  });

  it('keeps only the tail of long event output', () => {
    const text = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n');
    const preview = eventPreview(text, 4, 80);
    expect(preview.split('\n')).toHaveLength(4);
    expect(preview).toContain('line 20');
    expect(preview).not.toContain('line 1\n');
    expect(preview.length).toBeLessThanOrEqual(81);
  });

  it('maps project states to terminal colors', () => {
    expect(stateTone('COMPLETED')).toBe('success');
    expect(stateTone('FAILED')).toBe('danger');
    expect(stateTone('AWAITING_PATCH')).toBe('warning');
    expect(stateTone('EXECUTING')).toBe('info');
    expect(stateTone('CREATED')).toBe('neutral');
  });
});