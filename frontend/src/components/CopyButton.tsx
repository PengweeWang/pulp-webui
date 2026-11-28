import { useEffect, useRef, useState } from 'react';
import { CheckOutlined, CloseCircleOutlined, CopyOutlined } from '@ant-design/icons';
import { Button, theme } from 'antd';

interface CopyButtonProps {
  text: string;
  label?: string;
  ariaLabel?: string;
  size?: 'small' | 'middle';
  type?: 'default' | 'text' | 'link';
}

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export function CopyButton({
  text,
  label = '复制',
  ariaLabel,
  size = 'small',
  type = 'default',
}: CopyButtonProps) {
  const { token } = theme.useToken();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    if (!text) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      } else {
        ok = legacyCopy(text);
      }
    } catch {
      ok = legacyCopy(text);
    }
    setState(ok ? 'copied' : 'failed');
    timerRef.current = window.setTimeout(() => setState('idle'), 2000);
  }

  return (
    <Button
      size={size}
      type={type}
      aria-label={ariaLabel || `${label}内容`}
      onClick={() => void handleCopy()}
      icon={
        state === 'copied' ? (
          <CheckOutlined style={{ color: token.colorSuccess }} />
        ) : state === 'failed' ? (
          <CloseCircleOutlined style={{ color: token.colorError }} />
        ) : (
          <CopyOutlined />
        )
      }
    >
      {state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : label}
    </Button>
  );
}
