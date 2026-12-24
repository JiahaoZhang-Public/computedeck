import { Copy } from 'lucide-react';

/**
 * A command as copied, its lines breaking only between words, "-t 04:00:00" being one of them,
 * and after a comma: a list of nodes may be longer than the line.
 */
export function Words({ text }: { text: string }) {
  const lines = text.split('\n');
  if (lines.length === 1) return words(text);
  // Each line is a block, so that what wraps stands indented under its own line.
  return lines.map((line, index) => (
    <span key={index} className="command-line">
      {words(line)}
      {index < lines.length - 1 && '\n'}
    </span>
  ));
}

const words = (line: string) =>
  line.split(/((?<!(?:^|\s)-\w) | (?=-)|(?<=,)(?!$))/).map((part, index) =>
    // Spaces stay as written, so a selection copies the same text.
    part === ' ' ? (
      part
    ) : !part ? (
      <wbr key={index} />
    ) : (
      <span key={index} className="nowrap">
        {part}
      </span>
    ),
  );

/** A command for a terminal: one look on every page, with its copy action at the end. */
export function Command({
  text,
  label,
  copy,
  disabled,
  unread,
}: {
  text: string;
  /** What the button copies, for those who hear it without seeing the command. */
  label: string;
  copy: () => void;
  disabled?: boolean;
  /** Not all of it is read yet: the box keeps the room of the text, which is not shown. */
  unread?: boolean;
}) {
  return (
    <div className="command">
      <code style={unread ? { visibility: 'hidden' } : undefined}>
        <Words text={text} />
      </code>
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        title={label}
        disabled={disabled || unread}
        onClick={copy}
      >
        <Copy size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
