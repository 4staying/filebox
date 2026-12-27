import { useState, type ComponentPropsWithRef, type CSSProperties } from 'react';
import { isIosDevice } from '../state/usePwaInstall';
import { c, compactControl } from '../theme';

type Props = Omit<ComponentPropsWithRef<'input'>, 'width'> & {
  /** Use the compact frame, or retain the native input's desktop style. */
  compact?: boolean;
  frameStyle?: CSSProperties;
  width?: CSSProperties['width'];
  invalid?: boolean;
  plain?: boolean;
  endInset?: number;
};

export function TextInput({
  compact = true, style, frameStyle, width = '100%', invalid, plain, endInset,
  onFocus, onBlur, ...props
}: Props) {
  const [focused, setFocused] = useState(false);
  // iOS zooms in on small native controls. Scale only the text and its padding
  // inside a fixed-size frame, leaving the border and hit area unchanged.
  const size = typeof frameStyle?.fontSize === 'number' ? frameStyle.fontSize : compactControl.fontSize;
  const scale = compact && isIosDevice() ? size / 16 : 1;
  const extent = `${100 / scale}%`;
  const borderColor = invalid ? c.danger : focused ? c.accent : c.border;

  // Keep the same native input (including focus, selection and autofill) on rotation.
  return (
    <span style={compact ? {
      ...compactControl, display: 'block', minWidth: 0, width, overflow: 'hidden',
      minHeight: frameStyle?.height ?? compactControl.height,
      background: plain ? 'transparent' : c.surface, border: plain ? 0 : `1px solid ${borderColor}`,
      boxShadow: focused && !invalid && !plain ? `0 0 0 2px ${c.accentBg}` : undefined,
      ...frameStyle,
    } : { display: 'contents' }}>
      <input
        {...props}
        onFocus={event => { setFocused(true); onFocus?.(event); }}
        onBlur={event => { setFocused(false); onBlur?.(event); }}
        style={compact ? {
          display: 'block', width: extent, height: extent,
          padding: plain ? 0 : `0 ${(endInset ?? 8) / scale}px 0 ${8 / scale}px`,
          appearance: 'none', border: 0, outline: 'none', background: 'transparent', color: c.text,
          fontFamily: compactControl.fontFamily, fontSize: size / scale, fontWeight: compactControl.fontWeight,
          fontVariantNumeric: 'tabular-nums',
          ...(scale === 1 ? null : { transform: `scale(${scale})`, transformOrigin: 'top left' }),
        } : style}
      />
    </span>
  );
}
