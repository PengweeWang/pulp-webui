import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ClusterOutlined,
  CodeOutlined,
  ContainerOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  ExperimentOutlined,
  HddOutlined,
  PythonOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Flex,
  Popconfirm,
  Progress,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  theme,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, formatBytes } from '../api/client';
import { JobCard } from '../components/TaskDrawer';
import { useActionFeedback } from '../hooks/useWorkspace';
import type { Job, SystemOverview } from '../types/api';

interface DashboardPageProps {
  onNavigate: (tab: string) => void;
  onOpenTaskDrawer: () => void;
}

interface RegistryRow {
  key: string;
  title: string;
  plugin: string;
  protocol: string;
  count: number;
  unit: string;
  icon: React.ReactNode;
}

export function DashboardPage({ onNavigate, onOpenTaskDrawer }: DashboardPageProps) {
  const qc = useQueryClient();
  const { token } = theme.useToken();
  const { runAction, isBusy } = useActionFeedback();

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
    refetchInterval: 15000,
  });

  const data = overviewQuery.data;
  const storage = data?.storage || {};
  const usedPct =
    storage.total && storage.used ? Math.round((storage.used / storage.total) * 100) : 0;

  async function handleOrphanCleanup() {
    await runAction(
      async () => {
        const job = await apiFetch<Job>('/api/v1/system/orphan-cleanup', {
          method: 'POST',
          body: JSON.stringify({ protection_time: 0 }),
        });
        onOpenTaskDrawer();
        void qc.invalidateQueries({ queryKey: ['system-overview'] });
        return job;
      },
      {
        busyKey: 'orphan-cleanup',
        infoMsg: '已提交 Pulp 孤儿数据清理任务',
        errorPrefix: '提交孤儿清理失败',
      }
    );
  }

  const registries: RegistryRow[] = [
    {
      key: 'deb',
      title: 'Ubuntu APT',
      plugin: 'deb',
      protocol: 'APT / Release + Pool',
      count: data?.counts.deb_repos ?? 0,
      unit: '个仓库',
      icon: <SafetyCertificateOutlined />,
    },
    {
      key: 'pypi',
      title: 'PyPI Python 源',
      plugin: 'python',
      protocol: 'PEP 503 Simple + Twine Legacy',
      count: data?.counts.python_repos ?? 0,
      unit: '个仓库',
      icon: <PythonOutlined />,
    },
    {
      key: 'uv',
      title: 'uv Python 解释器',
      plugin: 'file',
      protocol: 'python-build-standalone 静态树',
      count: data?.counts.uv_repos ?? 0,
      unit: '个仓库',
      icon: <CodeOutlined />,
    },
    {
      key: 'conda',
      title: 'Conda 离线频道',
      plugin: 'file',
      protocol: 'subdir + repodata.json 索引',
      count: data?.counts.conda_repos ?? 0,
      unit: '个频道',
      icon: <ExperimentOutlined />,
    },
    {
      key: 'docker',
      title: 'Docker 容器镜像',
      plugin: 'container',
      protocol: 'Docker Registry V2 (HTTP)',
      count: data?.counts.docker_repos ?? 0,
      unit: '个镜像库',
      icon: <ContainerOutlined />,
    },
  ];

  const columns: ColumnsType<RegistryRow> = [
    {
      title: '制品源类型',
      dataIndex: 'title',
      render: (_: string, r) => (
        <Space size={8}>
          <span style={{ color: token.colorPrimary }}>{r.icon}</span>
          <Typography.Text strong>{r.title}</Typography.Text>
        </Space>
      ),
    },
    {
      title: 'Pulp 插件版本',
      dataIndex: 'plugin',
      render: (plugin: string) => {
        const ver = data?.plugins?.[plugin];
        return <Tag style={{ fontFamily: 'monospace' }}>{ver ? `pulp_${plugin} ${ver}` : `pulp_${plugin}`}</Tag>;
      },
    },
    {
      title: '协议与目录规范',
      dataIndex: 'protocol',
      render: (val: string) => <Typography.Text type="secondary">{val}</Typography.Text>,
    },
    {
      title: '已建仓库数',
      dataIndex: 'count',
      sorter: (a, b) => a.count - b.count,
      render: (count: number, r) => (
        <span className="tabular-nums">
          {count} {r.unit}
        </span>
      ),
    },
    {
      title: '操作',
      key: 'action',
      align: 'right',
      render: (_: unknown, r) => (
        <Button type="link" size="small" icon={<ArrowRightOutlined />} onClick={() => onNavigate(r.key)}>
          管理
        </Button>
      ),
    },
  ];

  const cleanupBusy = isBusy('orphan-cleanup');

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Space wrap align="center">
          <Typography.Title level={4} style={{ margin: 0 }}>
            工作台概览
          </Typography.Title>
          <Tag style={{ fontFamily: 'monospace' }}>{data?.pulp_url || '-'}</Tag>
        </Space>

        <Space wrap>
          <Button
            icon={<ReloadOutlined />}
            loading={overviewQuery.isFetching}
            onClick={() => void overviewQuery.refetch()}
          >
            刷新状态
          </Button>
          <Popconfirm
            title="确认执行 Pulp 孤儿数据清理？"
            description="将执行 orphan_protection_time=0 清理所有无引用的孤立文件与镜像 Blob，操作不可逆。"
            okText="确认清理"
            okButtonProps={{ danger: true, loading: cleanupBusy }}
            cancelText="取消"
            onConfirm={() => void handleOrphanCleanup()}
          >
            <Button danger icon={<DeleteOutlined />} loading={cleanupBusy}>
              清理孤儿数据释放磁盘
            </Button>
          </Popconfirm>
        </Space>
      </Flex>

      {overviewQuery.isError ? (
        <Alert
          type="error"
          showIcon
          title={`无法连接 Pulp 服务: ${(overviewQuery.error as Error).message}`}
        />
      ) : (
        <>
          <Row gutter={[16, 16]}>
            <Col xs={24} lg={8}>
              <Card
                size="small"
                loading={overviewQuery.isLoading}
                title="服务节点状态"
                extra={
                  data?.database_connected ? (
                    <Tag icon={<CheckCircleOutlined />} color="success">
                      健康运行
                    </Tag>
                  ) : (
                    <Tag icon={<CloseCircleOutlined />} color="error">
                      连接异常
                    </Tag>
                  )
                }
                style={{ height: '100%' }}
              >
                <Row gutter={16}>
                  <Col span={12}>
                    <Statistic
                      title="在线 Workers"
                      value={data?.online_workers ?? 0}
                      prefix={<ClusterOutlined />}
                    />
                  </Col>
                  <Col span={12}>
                    <Statistic
                      title="PostgreSQL"
                      value={data?.database_connected ? 'Connected' : 'Down'}
                      prefix={<DatabaseOutlined />}
                    />
                  </Col>
                </Row>
              </Card>
            </Col>

            <Col xs={24} lg={16}>
              <Card
                size="small"
                loading={overviewQuery.isLoading}
                title={
                  <Space size={6}>
                    <HddOutlined />
                    <span>Pulp 存储卷使用率 ({usedPct}%)</span>
                  </Space>
                }
                extra={
                  <Typography.Text type="secondary" className="tabular-nums" style={{ fontSize: 12 }}>
                    已用 <strong>{formatBytes(storage.used)}</strong> / 总计{' '}
                    <strong>{formatBytes(storage.total)}</strong> · 剩余{' '}
                    <strong>{formatBytes(storage.free)}</strong>
                  </Typography.Text>
                }
                style={{ height: '100%' }}
              >
                <Progress percent={usedPct} status="active" style={{ marginBottom: 14 }} />
                <Space wrap size={[6, 6]}>
                  {Object.entries(data?.plugins || {}).map(([name, ver]) => (
                    <Tag key={name} style={{ fontFamily: 'monospace', marginInlineEnd: 0 }}>
                      pulp_{name}: v{ver}
                    </Tag>
                  ))}
                </Space>
              </Card>
            </Col>
          </Row>

          <Card size="small" title="托管软件源与插件状态">
            <Table<RegistryRow>
              size="small"
              rowKey="key"
              loading={overviewQuery.isLoading}
              columns={columns}
              dataSource={registries}
              pagination={false}
              scroll={{ x: 'max-content' }}
              onRow={(record) => ({
                onClick: () => onNavigate(record.key),
                style: { cursor: 'pointer' },
              })}
            />
          </Card>
        </>
      )}

      <Card
        size="small"
        title="近期任务流水"
        extra={
          <Button type="link" size="small" onClick={() => onNavigate('tasks')}>
            查看全部任务与审计 →
          </Button>
        }
      >
        {!data?.recent_jobs?.length ? (
          <Empty description="暂无任务记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <Row gutter={[12, 12]}>
            {data.recent_jobs.slice(0, 4).map((job) => (
              <Col xs={24} lg={12} key={job.id}>
                <JobCard job={job} />
              </Col>
            ))}
          </Row>
        )}
      </Card>
    </Flex>
  );
}
