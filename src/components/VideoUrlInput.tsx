import React, { useRef, useEffect } from 'react';

const BIDI_CONTROL_REGEX = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\r\n]/g;

function cleanPastedUrlText(raw: string): string {
  return raw.replace(BIDI_CONTROL_REGEX, '');
}

export interface VideoUrlInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> {
  value: string;
  onValueChange: (nextValue: string) => void;
}

/**
 * Reusable Video URL input engineered to guarantee native long-press "Paste" (لصق),
 * keyboard Ctrl/Cmd+V paste, and Clipboard compatibility on Android, iOS, and Desktop browsers
 * without altering visual design or blocking OS context menus.
 */
export const VideoUrlInput = React.forwardRef<HTMLInputElement, VideoUrlInputProps>(
  (
    {
      value,
      onValueChange,
      onChange,
      onPaste,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel,
      onContextMenu,
      className = '',
      style,
      readOnly = false,
      disabled = false,
      ...rest
    },
    forwardedRef
  ) => {
    const innerRef = useRef<HTMLInputElement>(null);
    const holdTimerRef = useRef<number | null>(null);
    const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);

    const setRefs = (el: HTMLInputElement | null) => {
      innerRef.current = el;
      if (typeof forwardedRef === 'function') {
        forwardedRef(el);
      } else if (forwardedRef) {
        forwardedRef.current = el;
      }
    };

    const clearHoldTimer = () => {
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
      touchStartPosRef.current = null;
    };

    useEffect(() => {
      return () => {
        if (holdTimerRef.current !== null) {
          window.clearTimeout(holdTimerRef.current);
        }
      };
    }, []);

    const handleTouchStart = (e: React.TouchEvent<HTMLInputElement>) => {
      onTouchStart?.(e);
      if (disabled || readOnly || e.touches.length !== 1) return;

      const touch = e.touches[0];
      touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };

      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
      }

      // On Android & iOS inside modals/scroll containers, ensuring focus during a stationary hold
      // guarantees the OS recognizes an active editable field and displays the native "Paste" menu.
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        const el = innerRef.current;
        if (el && !el.disabled && !el.readOnly && document.activeElement !== el) {
          try {
            el.focus({ preventScroll: true });
          } catch {
            el.focus();
          }
        }
      }, 200);
    };

    const handleTouchMove = (e: React.TouchEvent<HTMLInputElement>) => {
      onTouchMove?.(e);
      if (!touchStartPosRef.current || e.touches.length === 0) return;
      const touch = e.touches[0];
      const dx = Math.abs(touch.clientX - touchStartPosRef.current.x);
      const dy = Math.abs(touch.clientY - touchStartPosRef.current.y);
      if (dx > 8 || dy > 8) {
        clearHoldTimer();
      }
    };

    const handleTouchEnd = (e: React.TouchEvent<HTMLInputElement>) => {
      clearHoldTimer();
      onTouchEnd?.(e);
    };

    const handleTouchCancel = (e: React.TouchEvent<HTMLInputElement>) => {
      clearHoldTimer();
      onTouchCancel?.(e);
    };

    const handleContextMenu = (e: React.MouseEvent<HTMLInputElement>) => {
      onContextMenu?.(e);
      const el = e.currentTarget;
      if (!el.disabled && !el.readOnly && document.activeElement !== el) {
        try {
          el.focus({ preventScroll: true });
        } catch {
          el.focus();
        }
      }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
      onPaste?.(e);
      if (e.defaultPrevented || disabled || readOnly) return;

      const clipboard = e.clipboardData;
      if (!clipboard) return;

      const plain = clipboard.getData('text/plain');
      if (plain) {
        // Let the browser execute native paste directly; onChange strips any hidden bidi chars.
        return;
      }

      // Fallback when share-sheet or drag-and-drop only populates text/uri-list or HTML link
      const uriList = clipboard.getData('text/uri-list');
      const fallbackRaw = uriList
        ? uriList
            .split(/\r?\n/)
            .find((line) => line.trim() && !line.trim().startsWith('#')) || ''
        : '';

      if (fallbackRaw) {
        e.preventDefault();
        const cleaned = cleanPastedUrlText(fallbackRaw);
        const input = e.currentTarget;
        const start = input.selectionStart ?? value.length;
        const end = input.selectionEnd ?? value.length;
        const nextVal = value.slice(0, start) + cleaned + value.slice(end);
        onValueChange(nextVal);
        window.requestAnimationFrame(() => {
          try {
            const pos = start + cleaned.length;
            input.setSelectionRange(pos, pos);
          } catch {
            // Ignore selection errors
          }
        });
      }
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const sanitized = cleanPastedUrlText(e.target.value);
      onValueChange(sanitized);
      onChange?.(e);
    };

    return (
      <input
        ref={setRefs}
        type="text"
        inputMode="url"
        dir="ltr"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        readOnly={readOnly}
        disabled={disabled}
        value={value}
        onChange={handleChange}
        onPaste={handlePaste}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        onContextMenu={handleContextMenu}
        className={`video-url-input relative z-10 ${className}`.trim()}
        style={{
          direction: 'ltr',
          unicodeBidi: 'plaintext',
          userSelect: 'text',
          WebkitUserSelect: 'text',
          WebkitTouchCallout: 'default',
          touchAction: 'manipulation',
          pointerEvents: 'auto',
          ...style,
        }}
        {...rest}
      />
    );
  }
);

VideoUrlInput.displayName = 'VideoUrlInput';
