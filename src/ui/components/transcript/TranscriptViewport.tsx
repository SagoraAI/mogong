import { ScrollBox } from '../../ink/components/ScrollBox.js';
import type { SelectionSegment } from '../../ink/selection.js';
import type { TranscriptItem } from '../../types/message.js';
import { Messages } from '../messages/Messages.js';
import { SelectionHighlight } from './SelectionHighlight.js';

/** 转录视口（ScrollBox 裁剪 + overscan 虚拟窗口 + 选区高亮）。 */
export function TranscriptViewport({
  viewportRows,
  columns,
  innerOffset,
  visibleItems,
  isExpanded,
  selectionOverlay,
}: {
  viewportRows: number;
  columns: number;
  innerOffset: number;
  visibleItems: readonly TranscriptItem[];
  isExpanded: (id: number) => boolean;
  selectionOverlay: SelectionSegment[];
}) {
  return (
    <ScrollBox
      height={viewportRows}
      width={columns}
      contentOffset={innerOffset}
      overlay={<SelectionHighlight segments={selectionOverlay} />}
    >
      <Messages items={visibleItems} isExpanded={isExpanded} columns={columns} />
    </ScrollBox>
  );
}
