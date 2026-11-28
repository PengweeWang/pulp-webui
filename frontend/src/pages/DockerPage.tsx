import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BlockOutlined,
  CloudUploadOutlined,
  ContainerOutlined,
  DeleteOutlined,
  GlobalOutlined,
  LockOutlined,
  ReloadOutlined,
  SettingOutlined,
  TagsOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Empty,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  theme,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, formatBytes, formatTime } from '../api/client';
import { useBreadcrumbContext } from '../components/Breadcrumbs';
import { ClientSetupPanel } from '../components/ClientSetupPanel';
import { CopyButton } from '../components/CopyButton';
import { FileSourcePicker } from '../components/FileSourcePicker';
import {
  useActionFeedback,
  useDebouncedValue,
  useInvalidateOnJob,
  usePublicEndpoints,
  useRepoSelection,
} from '../hooks/useWorkspace';
import type {
  DockerInspectResult,
  DockerManifest,
  DockerRepo,
  DockerTag,
  Job,
  SourceRef,
  SystemOverview,
} from '../types/api';

interface MappingRow {
  rowKey: string;
  source_ref: string;
  target_ref: string;
}

const TARGET_REF_RE = /^[a-z0-9][a-z0-9._/-]*:[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;

export function DockerPage({
  activeJobs,
  onOpenTaskDrawer,
}: {
  activeJobs: Job[];
  onOpenTaskDrawer: () => void;
}) {
  const qc = useQueryClient();
  const { token } = theme.useToken();
  const { runAction, isBusy, message } = useActionFeedback();

  const [detailTab, setDetailTab] = useState<'tags' | 'manifests' | 'setup'>('tags');
  const [manifestFilter, setManifestFilter] = useState<'all' | 'untagged'>('all');
  const [searchRepo, setSearchRepo] = useState('');
  const debouncedSearchRepo = useDebouncedValue(searchRepo, 200);

  const [importOpen, setImportOpen] = useState(false);
  const [inspectRes, setInspectRes] = useState<DockerInspectResult | null>(null);
  const [mappings, setMappings] = useState<MappingRow[]>([]);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
  });
  const reposQuery = useQuery({
    queryKey: ['docker-repos'],
    queryFn: () => apiFetch<DockerRepo[]>('/api/v1/docker/repositories'),
  });

  const allRepos = reposQuery.data || [];
  const [selectedRepo, setSelectedRepo] = useRepoSelection(allRepos);

  const repos = allRepos.filter(
    (r) =>
      !debouncedSearchRepo ||
      r.name.toLowerCase().includes(debouncedSearchRepo.toLowerCase()) ||
      (r.base_path || '').toLowerCase().includes(debouncedSearchRepo.toLowerCase())
  );

  const detailsQuery = useQuery({
    queryKey: ['docker-details', selectedRepo],
    queryFn: () =>
      apiFetch<{ repository: DockerRepo; tags: DockerTag[]; manifests: DockerManifest[] }>(
        `/api/v1/docker/repositories/${encodeURIComponent(selectedRepo)}/details`
      ),
    enabled: Boolean(selectedRepo),
  });

  useInvalidateOnJob(activeJobs, 'docker', [
    ['docker-repos'],
    ['docker-details', selectedRepo],
  ]);

  function closeImportModal() {
    setImportOpen(false);
    setInspectRes(null);
    setMappings([]);
  }

  async function handleInspectArchive(sources: SourceRef[]) {
    if (!sources.length) return;
    await runAction(
      async () => {
        const res = await apiFetch<DockerInspectResult>('/api/v1/docker/inspect', {
          method: 'POST',
          body: JSON.stringify({ source: sources[0] }),
        });
        setInspectRes(res);
        setMappings(
          res.images.map((img, idx) => ({
            rowKey: `${idx}-${img.source_ref}`,
            source_ref: img.source_ref,
            target_ref: img.suggested_target,
          }))
        );
      },
      {
        busyKey: 'inspect',
        errorPrefix: '解析镜像归档失败',
      }
    );
  }

  const hasInvalidMappings =
    mappings.length === 0 || mappings.some((m) => !TARGET_REF_RE.test(m.target_ref.trim()));

  async function handlePushArchive() {
    if (!inspectRes || !mappings.length) return;
    if (hasInvalidMappings) {
      message.warning('请确保所有推送目标路径格式为 namespace/repo:tag（小写字母与合法字符）');
      return;
    }
    await runAction(
      async () => {
        const job = await apiFetch<Job>('/api/v1/docker/import', {
          method: 'POST',
          body: JSON.stringify({
            source: { source: inspectRes.source, path: inspectRes.path },
            archive_format: inspectRes.archive_format,
            mappings: mappings.map((m) => ({
              source_ref: m.source_ref,
              target_ref: m.target_ref.trim(),
            })),
          }),
        });
        closeImportModal();
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'push',
        infoMsg: (job) => `已启动 skopeo 镜像推送任务 (${job.id})`,
        errorPrefix: '启动镜像推送失败',
      }
    );
  }

  async function handleTogglePrivacy(repo: DockerRepo) {
    await runAction(
      async () => {
        await apiFetch(
          `/api/v1/docker/repositories/${encodeURIComponent(repo.name)}/privacy`,
          {
            method: 'PATCH',
            body: JSON.stringify({ private: !repo.private }),
          }
        );
        void qc.invalidateQueries({ queryKey: ['docker-repos'] });
        void qc.invalidateQueries({ queryKey: ['docker-details', repo.name] });
      },
      {
        busyKey: `privacy:${repo.name}`,
        successMsg: `仓库 ${repo.name} 已设为${!repo.private ? '私有（需登录拉取）' : '公开（允许匿名拉取）'}`,
        errorPrefix: '更新仓库访问策略失败',
      }
    );
  }

  async function handleUntag(repoName: string, tag: string) {
    await runAction(
      async () => {
        await apiFetch(`/api/v1/docker/repositories/${encodeURIComponent(repoName)}/untag`, {
          method: 'POST',
          body: JSON.stringify({ tag }),
        });
        void qc.invalidateQueries({ queryKey: ['docker-details', repoName] });
      },
      {
        busyKey: `untag:${tag}`,
        successMsg: `已移除 Tag ${repoName}:${tag}`,
        errorPrefix: `移除 Tag ${tag} 失败`,
      }
    );
  }

  async function handleRemoveManifest(repoName: string, digest: string) {
    await runAction(
      async () => {
        await apiFetch(`/api/v1/docker/repositories/${encodeURIComponent(repoName)}/remove-image`, {
          method: 'POST',
          body: JSON.stringify({ digest }),
        });
        void qc.invalidateQueries({ queryKey: ['docker-details', repoName] });
      },
      {
        busyKey: `remove-manifest:${digest}`,
        successMsg: '已从仓库移除 Manifest',
        errorPrefix: '移除 Manifest 失败',
      }
    );
  }

  async function handleDeleteRepo(repoName: string) {
    await runAction(
      async () => {
        await apiFetch(`/api/v1/docker/repositories/${encodeURIComponent(repoName)}`, {
          method: 'DELETE',
        });
        if (selectedRepo === repoName) setSelectedRepo('');
        void qc.invalidateQueries({ queryKey: ['docker-repos'] });
        void qc.invalidateQueries({ queryKey: ['system-overview'] });
      },
      {
        busyKey: `delete:${repoName}`,
        successMsg: `已删除镜像仓库 ${repoName}`,
        errorPrefix: `删除仓库 ${repoName} 失败`,
      }
    );
  }

  const { host: registryHost } = usePublicEndpoints(overviewQuery.data?.public_url);

  const currentRepo = detailsQuery.data?.repository || allRepos.find((r) => r.name === selectedRepo);
  useBreadcrumbContext(selectedRepo || null);

  const tags = detailsQuery.data?.tags || [];
  const manifests = detailsQuery.data?.manifests || [];

  const tagsByDigest = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const t of tags) {
      if (!t.digest) continue;
      const list = map.get(t.digest) || [];
      list.push(t.name);
      map.set(t.digest, list);
    }
    return map;
  }, [tags]);

  const childManifestRefs = useMemo(() => {
    const refs = new Set<string>();
    for (const m of manifests) {
      for (const child of m.listed_manifests || []) {
        if (child) refs.add(child);
      }
    }
    return refs;
  }, [manifests]);

  const isManifestSubImage = (m: DockerManifest) =>
    childManifestRefs.has(m.pulp_href) || childManifestRefs.has(m.digest);

  const untaggedManifests = useMemo(
    () =>
      manifests.filter(
        (m) => (tagsByDigest.get(m.digest) || []).length === 0 && !isManifestSubImage(m)
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [manifests, tagsByDigest, childManifestRefs]
  );

  const filteredManifests =
    manifestFilter === 'untagged' ? untaggedManifests : manifests;

  const basePath = currentRepo?.base_path || selectedRepo || 'library/ubuntu';
  const sampleTag = tags[0]?.name || 'latest';
  const pullCmd = `docker pull ${registryHost}/${basePath}:${sampleTag}`;

  const tagColumns: ColumnsType<DockerTag> = [
    {
      title: 'Tag',
      dataIndex: 'name',
      sorter: (a, b) => a.name.localeCompare(b.name),
      render: (n: string) => <strong style={{ fontFamily: 'monospace' }}>{n}</strong>,
    },
    {
      title: '架构 / 类型',
      key: 'arch',
      width: 140,
      render: (_: unknown, t) =>
        t.is_manifest_list ? (
          <Tag color="blue">multi-arch</Tag>
        ) : t.os || t.architecture ? (
          `${t.os}/${t.architecture}`
        ) : (
          '-'
        ),
    },
    {
      title: 'Manifest Digest',
      dataIndex: 'digest',
      render: (d: string) =>
        d ? (
          <Space size={4}>
            <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{d.slice(0, 19)}...</span>
            <CopyButton text={d} type="text" size="small" label="" ariaLabel="复制 Digest" />
          </Space>
        ) : (
          '-'
        ),
    },
    {
      title: '推送时间',
      dataIndex: 'pulp_created',
      width: 170,
      sorter: (a, b) => a.pulp_created.localeCompare(b.pulp_created),
      render: (t: string) => <span className="tabular-nums">{formatTime(t)}</span>,
    },
    {
      title: '操作',
      key: 'action',
      width: 170,
      render: (_: unknown, t) => (
        <Space size="small">
          <CopyButton
            text={`docker pull ${registryHost}/${basePath}:${t.name}`}
            label="Pull"
            size="small"
          />
          <Popconfirm
            title={`确认移除 Tag ${t.name}？`}
            okText="移除"
            okButtonProps={{ danger: true, loading: isBusy(`untag:${t.name}`) }}
            cancelText="取消"
            onConfirm={() => void handleUntag(selectedRepo, t.name)}
          >
            <Button size="small" danger type="link" loading={isBusy(`untag:${t.name}`)}>
              移除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const manifestColumns: ColumnsType<DockerManifest> = [
    {
      title: 'Digest',
      dataIndex: 'digest',
      sorter: (a, b) => a.digest.localeCompare(b.digest),
      render: (d: string) => (
        <Space size={4}>
          <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{d.slice(0, 22)}...</span>
          <CopyButton text={d} type="text" size="small" label="" ariaLabel="复制 Manifest Digest" />
        </Space>
      ),
    },
    {
      title: '关联 Tag / 角色',
      key: 'tags',
      render: (_: unknown, m) => {
        const linkedTags = tagsByDigest.get(m.digest) || [];
        if (linkedTags.length > 0) {
          return (
            <Space wrap size={4}>
              {linkedTags.map((tag) => (
                <Tag key={tag} style={{ fontFamily: 'monospace', marginInlineEnd: 0 }}>
                  {tag}
                </Tag>
              ))}
            </Space>
          );
        }
        if (isManifestSubImage(m)) {
          return <Tag color="cyan">Index 子镜像</Tag>;
        }
        return <Tag color="warning">Untagged</Tag>;
      },
    },
    {
      title: '平台 / MediaType',
      key: 'platform',
      sorter: (a, b) => a.media_type.localeCompare(b.media_type),
      render: (_: unknown, m) => (
        <div>
          <div>
            {m.listed_manifests && m.listed_manifests.length > 0
              ? `multi-arch (${m.listed_manifests.length})`
              : m.os || m.architecture
                ? `${m.os || '?'}/${m.architecture || '?'}`
                : '-'}
          </div>
          <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 11 }}>
            {m.media_type}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 130,
      render: (_: unknown, m) =>
        currentRepo?.repo_type === 'push' ? (
          <Popconfirm
            title="确认移除该 Manifest？"
            description="如果仍被 Tag 或多架构 Index 引用，建议先移除外层 Tag。"
            okText="确认移除"
            okButtonProps={{ danger: true, loading: isBusy(`remove-manifest:${m.digest}`) }}
            cancelText="取消"
            onConfirm={() => void handleRemoveManifest(selectedRepo, m.digest)}
          >
            <Button
              size="small"
              danger
              type="link"
              loading={isBusy(`remove-manifest:${m.digest}`)}
            >
              移除 Manifest
            </Button>
          </Popconfirm>
        ) : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            仅 Push 仓库支持
          </Typography.Text>
        ),
    },
  ];

  const mappingColumns: ColumnsType<MappingRow> = [
    {
      title: '包内源镜像 Tag',
      dataIndex: 'source_ref',
      render: (r: string) => <span style={{ fontFamily: 'monospace' }}>{r}</span>,
    },
    {
      title: '推送目标路径 (namespace/repo:tag)',
      dataIndex: 'target_ref',
      render: (val: string, record) => {
        const valid = TARGET_REF_RE.test(val.trim());
        return (
          <Input
            size="small"
            status={!valid ? 'error' : undefined}
            aria-label={`目标路径 ${record.source_ref}`}
            value={val}
            style={{ fontFamily: 'monospace' }}
            onChange={(e) => {
              const v = e.target.value;
              setMappings((prev) =>
                prev.map((row) => (row.rowKey === record.rowKey ? { ...row, target_ref: v } : row))
              );
            }}
          />
        );
      },
    },
    {
      title: '拉取命令预览',
      key: 'preview',
      render: (_: unknown, row) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          docker pull {registryHost}/{row.target_ref}
        </Typography.Text>
      ),
    },
    {
      title: '操作',
      key: 'remove',
      width: 70,
      align: 'right',
      render: (_: unknown, row) => (
        <Button
          size="small"
          type="text"
          danger
          icon={<DeleteOutlined />}
          disabled={mappings.length <= 1}
          aria-label={`移除映射 ${row.source_ref}`}
          onClick={() =>
            setMappings((prev) => prev.filter((item) => item.rowKey !== row.rowKey))
          }
        />
      ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      {reposQuery.isError && (
        <Alert
          type="error"
          showIcon
          title={`加载镜像仓库列表失败: ${(reposQuery.error as Error).message}`}
        />
      )}

      <Card size="small" styles={{ body: { padding: '14px 16px' } }}>
        <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            Docker 镜像仓库管理 (pulp_container)
          </Typography.Title>
          <Space wrap>
            <Button
              icon={<ReloadOutlined />}
              loading={reposQuery.isFetching || detailsQuery.isFetching}
              onClick={() => {
                void reposQuery.refetch();
                if (selectedRepo) void detailsQuery.refetch();
              }}
            >
              刷新列表
            </Button>
            <Button
              type="primary"
              icon={<CloudUploadOutlined />}
              onClick={() => setImportOpen(true)}
            >
              导入镜像归档 (.tar)
            </Button>
          </Space>
        </Flex>

        <Descriptions
          bordered
          size="small"
          column={{ xs: 1, sm: 2, lg: 4 }}
          style={{ marginTop: 12 }}
          items={[
            {
              key: 'host',
              label: 'Registry V2 地址',
              children: (
                <Flex justify="space-between" align="center" gap={8}>
                  <code>{registryHost}</code>
                  <CopyButton text={registryHost} type="text" size="small" />
                </Flex>
              ),
            },
            {
              key: 'count',
              label: '托管镜像仓库',
              children: <span className="tabular-nums">{allRepos.length} 个</span>,
            },
            {
              key: 'sel',
              label: '当前选中 Tag / Manifest',
              children: selectedRepo ? (
                <span className="tabular-nums">
                  {tags.length} Tag · {manifests.length} Manifest
                </span>
              ) : (
                '-'
              ),
            },
            {
              key: 'policy',
              label: 'Pull 访问策略',
              children: currentRepo ? (
                currentRepo.private ? (
                  <Tag icon={<LockOutlined />} color="warning" style={{ marginInlineEnd: 0 }}>
                    私有 (需登录)
                  </Tag>
                ) : (
                  <Tag icon={<GlobalOutlined />} color="success" style={{ marginInlineEnd: 0 }}>
                    公开 (匿名 Pull)
                  </Tag>
                )
              ) : (
                '-'
              ),
            },
          ]}
        />
      </Card>

      <Row gutter={[16, 16]} align="top">
        <Col xs={24} lg={8}>
          <Card
            size="small"
            title={`镜像仓库 (${repos.length})`}
            extra={
              <Input.Search
                size="small"
                allowClear
                placeholder="过滤仓库名..."
                value={searchRepo}
                onChange={(e) => setSearchRepo(e.target.value)}
                style={{ width: 150 }}
              />
            }
            styles={{ body: { padding: 8, maxHeight: 540, overflowY: 'auto' } }}
          >
            {!repos.length ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={reposQuery.isLoading ? '加载中...' : '暂无容器镜像仓库'}
              />
            ) : (
              <Flex vertical gap={4}>
                {repos.map((r) => {
                  const active = r.name === selectedRepo;
                  return (
                    <Flex
                      key={r.pulp_href}
                      align="center"
                      justify="space-between"
                      gap={8}
                      onClick={() => setSelectedRepo(r.name)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        backgroundColor: active ? token.colorPrimaryBg : 'transparent',
                        border: `1px solid ${active ? token.colorPrimaryBorder : 'transparent'}`,
                      }}
                    >
                      <Space size={8} style={{ minWidth: 0, flex: 1 }}>
                        <ContainerOutlined style={{ color: token.colorPrimary }} />
                        <div style={{ minWidth: 0 }}>
                          <Space size={6}>
                            <Tooltip title={r.name}>
                              <Typography.Text strong ellipsis style={{ maxWidth: 130 }}>
                                {r.name}
                              </Typography.Text>
                            </Tooltip>
                            <Tag style={{ fontSize: 10, marginInlineEnd: 0 }}>{r.repo_type}</Tag>
                          </Space>
                          <Typography.Text
                            type="secondary"
                            style={{ display: 'block', fontSize: 11, fontFamily: 'monospace' }}
                            ellipsis={{ tooltip: `/${r.base_path || r.name}` }}
                          >
                            /{r.base_path || r.name}
                          </Typography.Text>
                        </div>
                      </Space>

                      <Space size={4} onClick={(e) => e.stopPropagation()}>
                        <Switch
                          size="small"
                          loading={isBusy(`privacy:${r.name}`)}
                          checked={!r.private}
                          checkedChildren="公"
                          unCheckedChildren="私"
                          aria-label={`切换 ${r.name} 公开状态`}
                          onChange={() => void handleTogglePrivacy(r)}
                        />
                        <Popconfirm
                          title={`确认删除镜像仓库 ${r.name}？`}
                          description="将销毁关联的 Distribution，镜像 Blob 需后续清理孤儿释放。"
                          okText="确认删除"
                          okButtonProps={{ danger: true, loading: isBusy(`delete:${r.name}`) }}
                          cancelText="取消"
                          onConfirm={() => void handleDeleteRepo(r.name)}
                        >
                          <Button
                            size="small"
                            type="text"
                            danger
                            loading={isBusy(`delete:${r.name}`)}
                            icon={<DeleteOutlined />}
                            aria-label={`删除仓库 ${r.name}`}
                          />
                        </Popconfirm>
                      </Space>
                    </Flex>
                  );
                })}
              </Flex>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={16}>
          <Card
            size="small"
            title={
              currentRepo ? (
                <Space wrap size={8}>
                  <span>{currentRepo.name}</span>
                  <Tag>{currentRepo.repo_type}</Tag>
                  <Typography.Text
                    type="secondary"
                    style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 400 }}
                  >
                    {pullCmd}
                  </Typography.Text>
                </Space>
              ) : (
                '仓库详情'
              )
            }
            extra={
              currentRepo && (
                <Space size="small">
                  <CopyButton text={pullCmd} label="复制 Pull" />
                  <Button
                    size="small"
                    loading={isBusy(`privacy:${currentRepo.name}`)}
                    icon={currentRepo.private ? <GlobalOutlined /> : <LockOutlined />}
                    onClick={() => void handleTogglePrivacy(currentRepo)}
                  >
                    {currentRepo.private ? '设为公开' : '设为私有'}
                  </Button>
                </Space>
              )
            }
          >
            {detailsQuery.isError && (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 12 }}
                title={`加载仓库详情失败: ${(detailsQuery.error as Error).message}`}
              />
            )}

            {!currentRepo ? (
              <Empty description="请从左侧选择一个镜像仓库，或点击上方「导入镜像归档」" />
            ) : (
              <Tabs
                activeKey={detailTab}
                onChange={(k) => setDetailTab(k as 'tags' | 'manifests' | 'setup')}
                items={[
                  {
                    key: 'tags',
                    label: (
                      <Space size={6}>
                        <TagsOutlined />
                        <span>Tag 列表 ({tags.length})</span>
                      </Space>
                    ),
                    children: (
                      <Table<DockerTag>
                        size="small"
                        rowKey="pulp_href"
                        loading={detailsQuery.isLoading || detailsQuery.isFetching}
                        columns={tagColumns}
                        dataSource={tags}
                        pagination={false}
                        scroll={{ x: 'max-content' }}
                        locale={{ emptyText: '当前仓库暂无 Tag' }}
                      />
                    ),
                  },
                  {
                    key: 'manifests',
                    label: (
                      <Space size={6}>
                        <BlockOutlined />
                        <span>Manifest 清单 ({manifests.length})</span>
                      </Space>
                    ),
                    children: (
                      <Flex vertical gap={10}>
                        <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                          <Segmented<'all' | 'untagged'>
                            size="small"
                            value={manifestFilter}
                            onChange={setManifestFilter}
                            options={[
                              { value: 'all', label: `全部 (${manifests.length})` },
                              { value: 'untagged', label: `仅 Untagged (${untaggedManifests.length})` },
                            ]}
                          />
                        </Flex>
                        <Table<DockerManifest>
                          size="small"
                          rowKey="pulp_href"
                          loading={detailsQuery.isLoading || detailsQuery.isFetching}
                          columns={manifestColumns}
                          dataSource={filteredManifests}
                          pagination={false}
                          scroll={{ x: 'max-content' }}
                          locale={{ emptyText: '暂无 Manifest 记录' }}
                        />
                      </Flex>
                    ),
                  },
                  {
                    key: 'setup',
                    label: (
                      <Space size={6}>
                        <SettingOutlined />
                        <span>客户端接入</span>
                      </Space>
                    ),
                    children: (
                      <ClientSetupPanel
                        snippets={[
                          {
                            title: '/etc/docker/daemon.json（所有需 push/pull 的内网节点）',
                            description: '保存后执行 sudo systemctl reload docker 生效',
                            code: `{\n  "insecure-registries": ["${registryHost}"]\n}`,
                            probeUrl: '/v2/',
                          },
                          ...(currentRepo.private
                            ? [
                                {
                                  title: '私有仓库认证 (Private)',
                                  description: '使用 Pulp 管理员账号登录后再执行 pull',
                                  code: `docker login ${registryHost} -u admin`,
                                },
                              ]
                            : []),
                          {
                            title: '拉取与短镜像名兼容',
                            code: `docker pull ${registryHost}/${basePath}:${sampleTag}\n# 如需兼容无域名镜像名:\ndocker tag ${registryHost}/${basePath}:${sampleTag} ${basePath.replace(/^library\//, '')}:${sampleTag}`,
                          },
                        ]}
                      />
                    ),
                  },
                ]}
              />
            )}
          </Card>
        </Col>
      </Row>

      <Modal
        title="导入离线 Docker 镜像归档 (.tar / .tar.gz)"
        open={importOpen}
        onCancel={closeImportModal}
        footer={null}
        width={980}
        destroyOnHidden
      >
        <Flex vertical gap={16} style={{ paddingTop: 8 }}>
          <FileSourcePicker
            accept=".tar,.tar.gz,.tgz"
            singleFile
            allowFolder={false}
            disabled={isBusy('inspect') || isBusy('push')}
            actionLabel="解析镜像归档"
            onSelectSources={handleInspectArchive}
          />

          {inspectRes && (
            <Card
              size="small"
              title={`归档: ${inspectRes.filename} (${formatBytes(inspectRes.size)}) · ${inspectRes.archive_format}`}
              extra={
                <Space>
                  <Button
                    size="small"
                    onClick={() => {
                      setInspectRes(null);
                      setMappings([]);
                    }}
                  >
                    重置
                  </Button>
                  <Button
                    type="primary"
                    size="small"
                    icon={<CloudUploadOutlined />}
                    loading={isBusy('push')}
                    disabled={!inspectRes.valid || hasInvalidMappings}
                    onClick={() => void handlePushArchive()}
                  >
                    确认通过 skopeo 推送入库
                  </Button>
                </Space>
              }
            >
              {!inspectRes.valid ? (
                <Alert
                  type="error"
                  showIcon
                  title={`归档解析失败: ${inspectRes.error}`}
                />
              ) : (
                <Table<MappingRow>
                  size="small"
                  rowKey="rowKey"
                  columns={mappingColumns}
                  dataSource={mappings}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              )}
            </Card>
          )}
        </Flex>
      </Modal>
    </Flex>
  );
}
