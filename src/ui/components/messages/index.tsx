import type { TranscriptItem } from '../../types/message.js';
import { AssistantTextMessage } from './AssistantTextMessage.js';
import { AssistantToolUseMessage } from './AssistantToolUseMessage.js';
import { BackgroundNotificationMessage } from './BackgroundNotificationMessage.js';
import { BannerMessage } from './BannerMessage.js';
import { SystemMessage } from './SystemMessage.js';
import { TodoMessage } from './TodoMessage.js';
import { TurnDurationMessage } from './TurnDurationMessage.js';
import { TurnSummaryMessage } from './TurnSummaryMessage.js';
import { UserPromptMessage } from './UserPromptMessage.js';

export { LOGO_ART } from './BannerMessage.js';

/** 单条转录消息视图分发（View 只做分发） */
export function ItemView({
  item,
  expanded = false,
  columns,
}: {
  item: TranscriptItem;
  expanded?: boolean;
  columns?: number;
}) {
  switch (item.kind) {
    case 'banner':
      return <BannerMessage item={item} />;
    case 'user':
      return <UserPromptMessage item={item} />;
    case 'assistant':
      return <AssistantTextMessage item={item} expanded={expanded} columns={columns} />;
    case 'summary':
      return <TurnSummaryMessage item={item} />;
    case 'background':
      return <BackgroundNotificationMessage item={item} />;
    case 'completion':
      return <TurnDurationMessage item={item} />;
    case 'tool':
      return <AssistantToolUseMessage item={item} expanded={expanded} />;
    case 'todos':
      return <TodoMessage item={item} />;
    case 'system':
      return <SystemMessage item={item} />;
  }
}

/** 兼容旧名称：Message === ItemView */
export const Message = ItemView;
