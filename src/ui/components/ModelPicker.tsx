import { Box, Text } from 'ink';
import { t } from '../../i18n.js';
import type { ModelOption, ModelPickerState } from '../types/message.js';

export function modelOptionText(opt: ModelOption): string {
  return `${opt.provider}/${opt.displayModel ?? opt.model}${opt.current ? ` ${t('tui.modelCurrent')}` : ''}`;
}

export function ModelPicker({ state }: { state: ModelPickerState }) {
  return (
    <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text color="cyan" bold>
        {t('tui.modelPickerTitle')}
      </Text>
      {state.options.map((opt, i) => {
        const selected = i === state.index;
        return (
          <Text key={`${opt.provider}/${opt.model}`} color={selected ? 'cyan' : undefined} bold={selected}>
            {selected ? '❯ ' : '  '}
            {modelOptionText(opt)}
          </Text>
        );
      })}
      <Text dimColor>{t('tui.modelPickerHint')}</Text>
    </Box>
  );
}
