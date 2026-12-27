import { useState, type ComponentPropsWithoutRef, type CSSProperties } from 'react';
import { isIosDevice } from '../state/usePwaInstall';
import { c, portControl } from '../theme';

type Props = Omit<ComponentPropsWithoutRef<'input'>, 'style' | 'width'> & {
  width?: CSSProperties['width'];
};

// Keep the native iOS font at its focus-zoom threshold. Scale the text field
// inside the frame so the visible type, border and hit area match other clients.
const iosScale = portControl.fontSize / 16;
const iosInput: CSSProperties = {
  fontSize: 16,
  width: `${100 / iosScale}%`,
  height: `${100 / iosScale}%`,
  transform: `scale(${iosScale})`,
  transformOrigin: 'top left',
};

export function PortInput({ width = '100%', onFocus, onBlur, ...props }: Props) {
  const [focused, setFocused] = useState(false);
  return (
    <span style={{
      ...portControl, display: 'block', minWidth: 0, width, overflow: 'hidden',
      background: c.surface, border: `1px solid ${focused ? c.accent : c.border}`,
      boxShadow: focused ? `0 0 0 2px ${c.accentBg}` : undefined,
    }}>
      <input
        {...props}
        onFocus={event => { setFocused(true); onFocus?.(event); }}
        onBlur={event => { setFocused(false); onBlur?.(event); }}
        style={{
          display: 'block', width: '100%', height: '100%', padding: '0 0.64em',
          appearance: 'none', border: 0, outline: 'none', background: 'transparent', color: c.text,
          fontFamily: portControl.fontFamily, fontSize: portControl.fontSize, fontWeight: 400,
          fontVariantNumeric: 'tabular-nums',
          ...(isIosDevice() ? iosInput : null),
        }}
      />
    </span>
  );
}
