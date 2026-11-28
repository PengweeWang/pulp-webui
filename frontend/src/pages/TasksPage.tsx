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
import type { AuditLog, Job } from '../types/api';

type StatusFilter = 'all' | 'running' | 'completed' | 'failed';

const ECO_LABELS: Record<string, string> = {
  deb: 'Ubuntu APT',
  pypi: 'PyPI 源',
  uv: 'uv Python',
  conda: 'Conda 频道',
  docker: 'Docker 镜像',
  system: '系统运维',
};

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
      title: '生态',
      dataIndex: 'ecosystem',
      width: 110,
      sorter: (a, b) => a.ecosystem.localeCompare(b.ecosystem),
      render: (eco: string) => <Tag style={{ textTransform: 'uppercase' }}>{eco}</Tag>,
    },
    {
      title: '动作',
      dataIndex: 'action',
      width: 150,
      sorter: (a, b) => a.action.localeCompare(b.action),
      render: (a: string) => <span style={{ fontFamily: 'monospace' }}>{a}</span>,
    },
    {
      title: '目标',
      dataIndex: 'target',
      width: 180,
      sorter: (a, b) => a.target.localeCompare(b.target),
      render: (t: string) => <Typography.Text strong>{t}</Typography.Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      sorter: (a, b) => a.status.localeCompare(b.status),
      render: (s: string) => (
        <Tag color={s === 'success' ? 'success' : 'error'}>{s}</Tag>
      ),
    },
    {
      title: '摘要',
      dataIndex: 'details',
      ellipsis: true,
      render: (d: Record<string, unknown>) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {JSON.stringify(d)}
        </Typography.Text>
      ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Card size="small">
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            任务中心与审计日志
          </Typography.Title>

          <Space wrap>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="过滤标题 / 目标 / 动作..."
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ width: 220 }}
            />
            <Select<string>
              aria-label="生态筛选"
              value={ecoFilter}
              onChange={setEcoFilter}
              style={{ minWidth: 150 }}
              options={[
                { value: 'all', label: '全部生态' },
                ...ecosystems.map((eco) => ({
                  value: eco,
                  label: ECO_LABELS[eco] || eco,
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
      </Card>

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
                  <span>操作审计记录 ({(auditQuery.data || []).length})</span>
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
