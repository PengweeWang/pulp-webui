import type { ReactNode } from 'react';
import {
  CloudUploadOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { Button, Card, Descriptions, Flex, Select, Space, Tag, Typography } from 'antd';
import { CopyButton } from './CopyButton';

export interface RepoOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
}

export interface MetricItem {
  label: string;
  value: ReactNode;
  copyText?: string;
}

interface RepoWorkspaceHeaderProps {
  title: string;
  repos: RepoOption[];
  selectedRepo: string;
  onSelectRepo: (name: string) => void;
  onCreateRepo: () => void;
  onDeleteRepo?: () => void;
  deleteLoading?: boolean;
  onOpenImport?: () => void;
  importLabel?: string;
  onRefresh?: () => void;
  refreshLoading?: boolean;
  extraActions?: ReactNode;
  metrics?: MetricItem[];
}

export function RepoWorkspaceHeader({
  title,
  repos,
  selectedRepo,
  onSelectRepo,
  onCreateRepo,
  onDeleteRepo,
  deleteLoading = false,
  onOpenImport,
  importLabel = '导入离线包',
  onRefresh,
  refreshLoading = false,
  extraActions,
  metrics = [],
}: RepoWorkspaceHeaderProps) {
  return (
    <Card size="small" styles={{ body: { padding: '14px 16px' } }}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {title}
        </Typography.Title>

        <Space wrap size="small">
          <Select<string>
            showSearch={{ optionFilterProp: 'label' }}
            aria-label="切换仓库"
            placeholder={repos.length === 0 ? '暂无仓库，请先新建' : '选择或搜索仓库'}
            value={selectedRepo || undefined}
            onChange={(val) => onSelectRepo(val)}
            style={{ minWidth: 220, maxWidth: 320 }}
            popupMatchSelectWidth={false}
            prefix={<DatabaseOutlined />}
            notFoundContent="暂无仓库"
            options={repos.map((r) => ({
              value: r.value,
              label: r.label,
              description: r.description,
              badge: r.badge,
            }))}
            optionRender={(opt) => (
              <div style={{ padding: '2px 0' }}>
                <Flex align="center" gap={6}>
                  <span style={{ fontWeight: 500 }}>{opt.data.label}</span>
                  {opt.data.badge && (
                    <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>{opt.data.badge}</Tag>
                  )}
                </Flex>
                {opt.data.description && (
                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 11, fontFamily: 'monospace', display: 'block' }}
                  >
                    {opt.data.description}
                  </Typography.Text>
                )}
              </div>
            )}
          />

          <Button icon={<PlusOutlined />} onClick={onCreateRepo}>
            新建仓库
          </Button>

          {selectedRepo && onRefresh && (
            <Button
              icon={<ReloadOutlined />}
              loading={refreshLoading}
              title="刷新仓库列表与包清单"
              onClick={onRefresh}
            >
              刷新
            </Button>
          )}

          {selectedRepo && extraActions}

          {selectedRepo && onOpenImport && (
            <Button type="primary" icon={<CloudUploadOutlined />} onClick={onOpenImport}>
              {importLabel}
            </Button>
          )}

          {selectedRepo && onDeleteRepo && (
            <Button
              danger
              icon={<DeleteOutlined />}
              loading={deleteLoading}
              title="删除当前仓库"
              aria-label={`删除仓库 ${selectedRepo}`}
              onClick={onDeleteRepo}
            />
          )}
        </Space>
      </Flex>

      {selectedRepo && metrics.length > 0 && (
        <Descriptions
          bordered
          size="small"
          column={{ xs: 1, sm: 2, lg: 4 }}
          style={{ marginTop: 12 }}
          items={metrics.map((m, idx) => ({
            key: String(idx),
            label: m.label,
            children: (
              <Flex justify="space-between" align="center" gap={8} style={{ minWidth: 0 }}>
                <Typography.Text
                  ellipsis={{ tooltip: typeof m.copyText === 'string' ? m.copyText : true }}
                  style={{ minWidth: 0 }}
                >
                  {m.value}
                </Typography.Text>
                {m.copyText && <CopyButton text={m.copyText} type="text" size="small" />}
              </Flex>
            ),
          }))}
        />
      )}
    </Card>
  );
}
