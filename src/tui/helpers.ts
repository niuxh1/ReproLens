export type TuiCommandName =
  | 'help' | 'quit' | 'open' | 'next' | 'start' | 'claims' | 'confirm'
  | 'approve' | 'reject' | 'stop' | 'report' | 'refresh' | 'message';

export interface TuiCommand {
  name: TuiCommandName | (string & {});
  args: string[];
  raw: string;
}

export type StateTone = 'success' | 'danger' | 'warning' | 'info' | 'neutral';

export function parseCommand(input: string): TuiCommand | null {
  const raw = input.trim();
  if (!raw) return null;
  if (!raw.startsWith('/')) return { name: 'message', args: [raw], raw };
  const parts = raw.slice(1).trim().split(/\s+/);
  const name = (parts.shift() ?? '').toLowerCase();
  return { name, args: parts, raw };
}

export function normalizeTerminalText(value: string): string {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.split('\r').filter(Boolean).pop() ?? '')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function eventPreview(value: string, maxLines = 4, maxChars = 700): string {
  const normalized = normalizeTerminalText(value);
  if (!normalized) return '';
  let preview = normalized.split('\n').slice(-maxLines).join('\n');
  if (preview.length > maxChars) preview = `...${preview.slice(-maxChars)}`;
  return preview;
}

export function stateTone(state: string): StateTone {
  if (state === 'COMPLETED') return 'success';
  if (state === 'FAILED' || state === 'STOPPED') return 'danger';
  if (state === 'AWAITING_PATCH' || state === 'AWAITING_CLAIMS' || state === 'AWAITING_PLAN') return 'warning';
  if (state === 'EXECUTING' || state === 'RETRYING' || state === 'VERIFYING' || state === 'REPORTING') return 'info';
  return 'neutral';
}