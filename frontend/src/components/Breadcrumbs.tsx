import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { CheckOutlined, HomeOutlined } from '@ant-design/icons';
import { Breadcrumb, Tag, Typography } from 'antd';
import type { BreadcrumbProps } from 'antd';

export interface BreadcrumbSibling {
  key: string;
  label: string;
  plugin?: string;
  badge?: number;
}

const BreadcrumbValueContext = createContext<string | null>(null);
const BreadcrumbSetterContext = createContext<((label: string | null) => void) | null>(null);

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [contextLabel, setContextLabel] = useState<string | null>(null);
  return (
    <BreadcrumbSetterContext.Provider value={setContextLabel}>
      <BreadcrumbValueContext.Provider value={contextLabel}>
        {children}
      </BreadcrumbValueContext.Provider>
    </BreadcrumbSetterContext.Provider>
  );
}

export function useBreadcrumbContext(label: string | null | undefined) {
  const setContextLabel = useContext(BreadcrumbSetterContext);
  useEffect(() => {
    if (!setContextLabel) return;
    setContextLabel(label || null);
    return () => setContextLabel(null);
  }, [setContextLabel, label]);
}

interface TopBreadcrumbsProps {
  sectionLabel: string | null;
  currentKey: string;
  currentLabel: string;
  siblings?: BreadcrumbSibling[];
  compact?: boolean;
  onNavigate: (key: string) => void;
}

export function TopBreadcrumbs({
  sectionLabel,
  currentKey,
  currentLabel,
  siblings = [],
  compact = false,
  onNavigate,
}: TopBreadcrumbsProps) {
  const activeRepo = useContext(BreadcrumbValueContext);
  const isDashboard = currentKey === 'dashboard';

  const items: NonNullable<BreadcrumbProps['items']> = [
    {
      title: (
        <a
          href="#/dashboard"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('dashboard');
          }}
        >
          <HomeOutlined style={{ marginRight: compact ? 0 : 6 }} />
          {!compact && '工作台'}
        </a>
      ),
    },
  ];

  if (!isDashboard && !compact && sectionLabel) {
    items.push({
      title: (
        <a
          href="#/dashboard"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('dashboard');
          }}
        >
          {sectionLabel}
        </a>
      ),
      ...(siblings.length > 1
        ? {
            menu: {
              items: siblings.map((s) => ({
                key: s.key,
                label: (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span>{s.label}</span>
                    {typeof s.badge === 'number' && (
                      <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{s.badge}</Tag>
                    )}
                  </span>
                ),
                icon: s.key === currentKey ? <CheckOutlined /> : undefined,
                onClick: () => onNavigate(s.key),
              })),
            },
          }
        : {}),
    });
  }

  if (!isDashboard) {
    items.push({
      title: (
        <Typography.Text ellipsis style={{ maxWidth: compact ? 110 : 180 }}>
          {currentLabel}
        </Typography.Text>
      ),
    });
  }

  if (!isDashboard && activeRepo && !compact) {
    items.push({
      title: (
        <Tag
          color="blue"
          style={{
            marginInlineEnd: 0,
            fontFamily: 'monospace',
            maxWidth: 160,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            verticalAlign: 'bottom',
          }}
          title={activeRepo}
        >
          {activeRepo}
        </Tag>
      ),
    });
  }

  return <Breadcrumb items={items} />;
}
