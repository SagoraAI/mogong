import type { TranscriptItem } from '../../types/message.js';
import { Message } from './index.js';

/** 转录消息列表视图 */
export function Messages({
  items,
  isExpanded,
  columns,
}: {
  items: readonly TranscriptItem[];
  isExpanded: (id: number) => boolean;
  columns: number;
}) {
  return (
    <>
      {items.map((item) => (
        <Message key={item.id} item={item} expanded={isExpanded(item.id)} columns={columns} />
      ))}
    </>
  );
}
