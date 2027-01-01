import { Box, Text } from 'ink';
import { hasMarkdownSyntax } from '../../utils/markdown.js';
import { KeyboardShortcutHint } from '../design-system/index.js';
import { runInBackgroundHint } from '../keybindings/index.js';
import { formatElapsedSeconds, oneLine, truncate } from '../message-format.js';
import type { LiveState } from '../types/message.js';
import { MarkdownView } from './MarkdownView.js';
import { BashCommandPreview } from './shell/BashCommandPreview.js';
import { liveToolElapsed } from './shell/bashLive.js';

export function LiveView({
  live,
  columns = 80,
  now,
  showThinking = true,
}: {
  live: LiveState;
  columns?: number;
  now?: number;
  showThinking?: boolean;
}) {
  if (!live.tool && !live.assistantText && !(showThinking && live.thinking)) return null;
  const toolElapsed = liveToolElapsed(live.tool, now);
  return (
    <Box flexDirection="column" marginTop={1}>
      {live.tool ? (
        <>
          <Text>
            <Text color="yellow">● </Text>
            {live.tool.description ? (
              <Text bold>{live.tool.description}</Text>
            ) : (
              <>
                <Text bold>{live.tool.name}</Text>
                <Text>
                  (<Text dimColor>{live.tool.summary}</Text>)
                </Text>
              </>
            )}
            {toolElapsed !== undefined && toolElapsed >= 1000 ? (
              <Text dimColor> · {formatElapsedSeconds(toolElapsed)}</Text>
            ) : null}
          </Text>
          {live.tool.name === 'Bash' && live.tool.description && live.tool.command ? (
            <BashCommandPreview command={live.tool.command} columns={columns} elapsedMs={toolElapsed} />
          ) : null}
          {live.tool.name === 'Bash' ? (
            <KeyboardShortcutHint
              action="task:background"
              context="Task"
              fallback="ctrl+b"
              format={(shortcut) => `     ${runInBackgroundHint(shortcut)}`}
            />
          ) : null}
        </>
      ) : null}
      {showThinking && live.thinking ? <Text dimColor>✻ {truncate(oneLine(live.thinking), 240)}</Text> : null}
      {live.assistantText ? (
        hasMarkdownSyntax(live.assistantText) ? (
          <MarkdownView text={live.assistantText} columns={columns} />
        ) : (
          <Text>{live.assistantText}</Text>
        )
      ) : null}
    </Box>
  );
}
