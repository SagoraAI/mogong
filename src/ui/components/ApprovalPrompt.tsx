import { Box, Text } from 'ink';
import { t } from '../../i18n.js';
import type { ApprovalState } from '../types/message.js';

export function ApprovalPrompt({ state }: { state: ApprovalState }) {
  return (
    <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="yellow" paddingX={1}>
      <Text color="yellow" bold>
        {t('tui.approvalTitle', { tool: state.toolName })}
      </Text>
      <Text>{state.summary}</Text>
      {state.reason ? <Text dimColor>{state.reason}</Text> : null}
      <Text>{t('tui.approvalHint')}</Text>
    </Box>
  );
}
