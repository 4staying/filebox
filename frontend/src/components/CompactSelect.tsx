import type { ComponentPropsWithRef, CSSProperties } from 'react';
import { c, compactControl } from '../theme';
import { IconChevronRight } from './icons';

type Props = ComponentPropsWithRef<'select'> & {
  compact?: boolean;
  frameStyle?: CSSProperties;
  arrowColor?: string;
};

/** Keep the native picker, with a consistent closed control on WebKit and Chromium. */
export function CompactSelect({ compact = true, frameStyle, style, arrowColor, ...props }: Props) {
  if (!compact) return <select {...props} style={style} />;
  return (
    <span style={{ display: 'block', position: 'relative', minWidth: 0, ...frameStyle }}>
      <select
        {...props}
        style={{
          ...compactControl, display: 'block', width: '100%', minWidth: 0, appearance: 'none',
          padding: '0 22px 0 8px', border: `1px solid ${c.border}`, background: c.surface,
          color: c.text, textOverflow: 'ellipsis', cursor: props.disabled ? 'default' : 'pointer',
          outlineColor: c.accent, outlineOffset: -1, outlineWidth: 1,
          ...style,
        }}
      />
      <IconChevronRight style={{
        position: 'absolute', right: 7, top: '50%', width: 12, height: 12, pointerEvents: 'none',
        transform: 'translateY(-50%) rotate(90deg)', color: arrowColor ?? c.textSecondary,
      }} />
    </span>
  );
}
