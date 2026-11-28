import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileTextOutlined, HistoryOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, formatTime } from '../api/client';
import { JobCard } from '../components/TaskDrawer';
import { ECOSYSTEM_LABELS, getEcosystemLabel } from '../hooks/useWorkspace';
import type { AuditLog, Job } from '../types/api';

type StatusFilter = 'all' | 'running' | 'completed' | 'failed';

const ACTION_LABELS: Record<string, string> = {
  orphan_cleanup: '存储垃圾清理',
  deb_import: '导入 APT 包',
  deb_publish: '刷新 APT 索引',
  pypi_import: '导入 PyPI 包',
  uv_import: '导入 Python 解释器',
  conda_import: '导入 Conda 包',
  conda_remove: '移除 Conda 包',
  conda_reindex: '重建 Conda 索引',
  conda_clear: '清空 Conda 频道',
  docker_import: '导入容器镜像',
};

function summarizeAuditDetails(details?: Record<string, unknown>): string {
  if (!details || Object.keys(details).length === 0) return '-';
  const parts: string[] = [];
  if (typeof details.error === 'string' && details.error) {
    parts.push(`失败: ${details.error}`);
  }
  const uploaded = details.uploaded_count ?? details.pushed_count ?? details.added;
  if (typeof uploaded === 'number') parts.push(`入库 ${uploaded} 项`);
  const skipped = details.skipped_count ?? details.skipped;
  if (typeof skipped === 'number' && skipped > 0) parts.push(`跳过 ${skipped} 项`);
  const failed = details.failed_count;
  if (typeof failed === 'number' && failed > 0) parts.push(`失败 ${failed} 项`);
  if (typeof details.removed === 'number') parts.push(`移除 ${details.removed} 项`);
  if (typeof details.count === 'number' && parts.length === 0) parts.push(`处理 ${details.count} 项`);
  if (parts.length > 0) return parts.join(' · ');
  const fallback = Object.entries(details)
    .filter(([k]) => !k.includes('href') && !k.includes('task'))
    .slice(0, 3)
    .map(([k, v]) => `${k}=${String(v)}`);
  return fallback.length > 0 ? fallback.join(' · ') : '查看展开详情';
}

export function TasksPage({ liveJobs }: { liveJobs: Job[] }) {
  const [tab, setTab] = useState<'jobs' | 'audit'>('jobs');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [ecoFilter, setEcoFilter] = useState<string>('all');
  const [keyword, setKeyword] = useState<string>('');

  const jobsQuery = useQuery({
    queryKey: ['tasks-list'],
    queryFn: () => apiFetch<Job[]>('/api/v1/tasks?limit=100'),
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiFetch<AuditLog[]>('/api/v1/system/audit-logs?limit=100'),
    enabled: tab === 'audit',
  });

  const mergedJobs = useMemo(() => {
    const jobMap = new Map<string, Job>();
    for (const j of jobsQuery.data || []) jobMap.set(j.id, j);
    for (const j of liveJobs) jobMap.set(j.id, j);
    return Array.from(jobMap.values()).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }, [jobsQuery.data, liveJobs]);

  const ecosystems = useMemo(
    () =>
      Array.from(
        new Set([
          ...mergedJobs.map((j) => j.ecosystem),
          ...(auditQuery.data || []).map((a) => a.ecosystem),
        ])
      )
        .filter(Boolean)
        .sort(),
    [mergedJobs, auditQuery.data]
  );

  const runningCount = mergedJobs.filter(
    (j) => j.status === 'running' || j.status === 'queued'
  ).length;
  const completedCount = mergedJobs.filter((j) => j.status === 'completed').length;
  const failedCount = mergedJobs.filter((j) => j.status === 'failed').length;

  const q = keyword.trim().toLowerCase();

  const filteredJobs = mergedJobs.filter((j) => {
    if (ecoFilter !== 'all' && j.ecosystem !== ecoFilter) return false;
    if (statusFilter === 'running' && j.status !== 'running' && j.status !== 'queued') return false;
    if (statusFilter === 'completed' && j.status !== 'completed') return false;
    if (statusFilter === 'failed' && j.status !== 'failed') return false;
    if (
      q &&
      !j.title.toLowerCase().includes(q) &&
      !j.id.toLowerCase().includes(q) &&
      !(j.error || '').toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  const filteredAudits = (auditQuery.data || []).filter((a) => {
    if (ecoFilter !== 'all' && a.ecosystem !== ecoFilter) return false;
    if (
      q &&
      !a.target.toLowerCase().includes(q) &&
      !a.action.toLowerCase().includes(q) &&
      !(ACTION_LABELS[a.action] || '').toLowerCase().includes(q) &&
      !JSON.stringify(a.details || {}).toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  const auditColumns: ColumnsType<AuditLog> = [
    {
      title: '时间',
      dataIndex: 'created_at',
      width: 170,
      sorter: (a, b) => a.created_at.localeCompare(b.created_at),
      defaultSortOrder: 'descend',
      render: (t: string) => <span className="tabular-nums">{formatTime(t)}</span>,
    },
    {
      title: '制品类型',
      dataIndex: 'ecosystem',
      width: 130,
      sorter: (a, b) => a.ecosystem.localeCompare(b.ecosystem),
      render: (eco: string) => <Tag style={{ marginInlineEnd: 0 }}>{getEcosystemLabel(eco)}</Tag>,
    },
    {
      title: '操作',
      dataIndex: 'action',
      width: 150,
      sorter: (a, b) => a.action.localeCompare(b.action),
      render: (a: string) => (
        <Typography.Text>{ACTION_LABELS[a] || a}</Typography.Text>
      ),
    },
    {
      title: '目标仓库',
      dataIndex: 'target',
      width: 180,
      sorter: (a, b) => a.target.localeCompare(b.target),
      render: (t: string) => <Typography.Text strong>{t}</Typography.Text>,
    },
    {
      title: '结果',
      dataIndex: 'status',
      width: 85,
      sorter: (a, b) => a.status.localeCompare(b.status),
      render: (s: string) => (
        <Tag color={s === 'success' ? 'success' : 'error'}>
          {s === 'success' ? '成功' : '失败'}
        </Tag>
      ),
    },
    {
      title: '摘要',
      dataIndex: 'details',
      ellipsis: true,
      render: (d: Record<string, unknown>) => (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {summarizeAuditDetails(d)}
        </Typography.Text>
      ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          任务与审计
        </Typography.Title>

        <Space wrap>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="过滤标题 / 目标 / 操作..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 220 }}
          />
          <Select<string>
            aria-label="类型筛选"
            value={ecoFilter}
            onChange={setEcoFilter}
            style={{ minWidth: 150 }}
            options={[
              { value: 'all', label: '全部类型' },
              ...ecosystems.map((eco) => ({
                value: eco,
                label: ECOSYSTEM_LABELS[eco] || eco,
              })),
            ]}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={jobsQuery.isFetching || auditQuery.isFetching}
            onClick={() => {
              void jobsQuery.refetch();
              if (tab === 'audit') {
                void auditQuery.refetch();
              }
            }}
          >
            刷新
          </Button>
        </Space>
      </Flex>

      <Card size="small">
        <Tabs
          activeKey={tab}
          onChange={(k) => setTab(k as 'jobs' | 'audit')}
          items={[
            {
              key: 'jobs',
              label: (
                <Space size={6}>
                  <HistoryOutlined />
                  <span>后台任务 ({mergedJobs.length})</span>
                </Space>
              ),
              children: (
                <Flex vertical gap={12}>
                  {jobsQuery.isError && (
                    <Alert
                      type="error"
                      showIcon
                      title={`加载任务历史失败: ${(jobsQuery.error as Error).message}`}
                    />
                  )}
                  <Segmented<StatusFilter>
                    value={statusFilter}
                    onChange={setStatusFilter}
                    options={[
                      { value: 'all', label: `全部 (${mergedJobs.length})` },
                      { value: 'running', label: `执行中 (${runningCount})` },
                      { value: 'completed', label: `已完成 (${completedCount})` },
                      { value: 'failed', label: `失败 (${failedCount})` },
                    ]}
                  />

                  {!filteredJobs.length ? (
                    <Empty description="当前筛选条件下暂无任务记录" />
                  ) : (
                    <Flex vertical gap={10}>
                      {filteredJobs.map((job) => (
                        <JobCard key={job.id} job={job} />
                      ))}
                    </Flex>
                  )}
                </Flex>
              ),
            },
            {
              key: 'audit',
              label: (
                <Space size={6}>
                  <FileTextOutlined />
                  <span>操作审计 ({(auditQuery.data || []).length})</span>
                </Space>
              ),
              children: (
                <Flex vertical gap={12}>
                  {auditQuery.isError && (
                    <Alert
                      type="error"
                      showIcon
                      title={`加载审计记录失败: ${(auditQuery.error as Error).message}`}
                    />
                  )}
                  <Table<AuditLog>
                    size="small"
                    rowKey="id"
                    loading={auditQuery.isLoading || auditQuery.isFetching}
                    columns={auditColumns}
                    dataSource={filteredAudits}
                    expandable={{
                      expandedRowRender: (record) => (
                        <pre className="pulp-code-block" style={{ margin: 0 }}>
                          <code>{JSON.stringify(record.details, null, 2)}</code>
                        </pre>
                      ),
                      rowExpandable: (record) =>
                        Boolean(record.details && Object.keys(record.details).length > 0),
                    }}
                    pagination={{ pageSize: 20, showSizeChanger: true }}
                    scroll={{ x: 'max-content' }}
                  />
                </Flex>
              ),
            },
          ]}
        />
      </Card>
    </Flex>
  );
}
