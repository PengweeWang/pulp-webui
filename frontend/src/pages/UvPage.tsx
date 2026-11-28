import { useCallback, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AppstoreOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  SettingOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, cleanupTempSources, formatBytes } from '../api/client';
import { useBreadcrumbContext } from '../components/Breadcrumbs';
import { ClientSetupPanel } from '../components/ClientSetupPanel';
import { CopyButton } from '../components/CopyButton';
import { CreateRepoModal } from '../components/CreateRepoModal';
import { FileSourcePicker } from '../components/FileSourcePicker';
import { RepoWorkspaceHeader } from '../components/RepoWorkspaceHeader';
import {
  useActionFeedback,
  useDebouncedValue,
  useInvalidateOnJob,
  usePublicEndpoints,
  useRepoSelection,
} from '../hooks/useWorkspace';
import type {
  FileRepo,
  Job,
  SourceRef,
  SystemOverview,
  UvInspectItem,
  UvMatrixItem,
} from '../types/api';

interface StoredFile {
  pulp_href: string;
  relative_path: string;
  sha256: string;
}

export function UvPage({
  activeJobs,
  onOpenTaskDrawer,
}: {
  activeJobs: Job[];
  onOpenTaskDrawer: () => void;
}) {
  const qc = useQueryClient();
  const { runAction, isBusy, message, modal } = useActionFeedback();

  const [subTab, setSubTab] = useState<'matrix' | 'files' | 'setup'>('matrix');
  const [matrixFilter, setMatrixFilter] = useState<'all' | 'present' | 'missing'>('all');
  const [fileSearch, setFileSearch] = useState('');
  const debouncedFileSearch = useDebouncedValue(fileSearch, 250);

  const [initOpen, setInitOpen] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [autoImport, setAutoImport] = useState(true);
  const [inspectNotice, setInspectNotice] = useState<string | null>(null);
  const [inspected, setInspected] = useState<UvInspectItem[]>([]);
  const [selectedHrefs, setSelectedHrefs] = useState<string[]>([]);

  const manifestInputRef = useRef<HTMLInputElement>(null);

  const overviewQuery = useQuery({
    queryKey: ['system-overview'],
    queryFn: () => apiFetch<SystemOverview>('/api/v1/system/overview'),
  });
  const reposQuery = useQuery({
    queryKey: ['uv-repos'],
    queryFn: () => apiFetch<FileRepo[]>('/api/v1/uv/repositories'),
  });

  const repos = useMemo(
    () =>
      [...(reposQuery.data || [])].sort((a, b) => {
        const aPref = a.ecosystem === 'uv-python' || a.pulp_labels?.ecosystem === 'uv-python' ? 0 : 1;
        const bPref = b.ecosystem === 'uv-python' || b.pulp_labels?.ecosystem === 'uv-python' ? 0 : 1;
        return aPref - bPref || a.name.localeCompare(b.name);
      }),
    [reposQuery.data]
  );

  const preferUvRepo = useCallback(
    (r: FileRepo) =>
      r.ecosystem === 'uv-python' ||
      r.pulp_labels?.ecosystem === 'uv-python' ||
      r.name.includes('uv'),
    []
  );
  const [selectedRepo, setSelectedRepo] = useRepoSelection(repos, preferUvRepo);

  const currentRepo = repos.find((r) => r.name === selectedRepo);
  useBreadcrumbContext(selectedRepo || null);

  const filesQuery = useQuery({
    queryKey: ['uv-files', selectedRepo],
    queryFn: () =>
      apiFetch<{
        files: StoredFile[];
        matrix: { has_manifest: boolean; source_filename: string; items: UvMatrixItem[] };
      }>(`/api/v1/uv/repositories/${encodeURIComponent(selectedRepo)}/files`),
    enabled: Boolean(selectedRepo),
  });

  useInvalidateOnJob(activeJobs, 'uv', [['uv-files', selectedRepo], ['uv-repos']]);

  function clearInspected() {
    if (inspected.length > 0) {
      void cleanupTempSources(inspected.map((i) => ({ source: i.source, path: i.path })));
    }
    setInspected([]);
    setInspectNotice(null);
  }

  function closeImportModal() {
    clearInspected();
    setImportOpen(false);
  }

  async function handleInitRepo(values: { name: string; base_path: string; description?: string }) {
    await runAction(
      async () => {
        await apiFetch('/api/v1/uv/repositories/init', {
          method: 'POST',
          body: JSON.stringify({
            name: values.name,
            base_path: values.base_path || values.name,
            description: values.description || '',
          }),
        });
        await qc.invalidateQueries({ queryKey: ['uv-repos'] });
        await qc.invalidateQueries({ queryKey: ['system-overview'] });
        setSelectedRepo(values.name);
        setInitOpen(false);
      },
      {
        busyKey: 'init-repo',
        successMsg: `已创建 uv Python 仓库 ${values.name}`,
        errorPrefix: '创建 uv Python 仓库失败',
      }
    );
  }

  async function handleManifestUpload(file: File) {
    await runAction(
      async () => {
        const form = new FormData();
        form.append('file', file);
        const res = await apiFetch<{ source_filename: string; count: number }>('/api/v1/uv/manifest', {
          method: 'POST',
          body: form,
        });
        setSubTab('matrix');
        void qc.invalidateQueries({ queryKey: ['uv-files', selectedRepo] });
        return res;
      },
      {
        busyKey: 'manifest-upload',
        successMsg: (res) => `已导入清单 ${res.source_filename}（共 ${res.count} 条记录）`,
        errorPrefix: '导入目标清单失败',
      }
    );
  }

  async function submitUvImport(itemsToImport: UvInspectItem[], autoTriggered = false) {
    if (!selectedRepo || !itemsToImport.length) return;
    if (itemsToImport.some((i) => !i.suggested_relative_path.trim())) {
      message.warning('存在空的 relative_path，请补全后再提交');
      return;
    }
    await runAction(
      async () => {
        const job = await apiFetch<Job>(
          `/api/v1/uv/repositories/${encodeURIComponent(selectedRepo)}/import`,
          {
            method: 'POST',
            body: JSON.stringify({
              extract_zip: false,
              items: itemsToImport.map((i) => ({
                source: i.source,
                path: i.path,
                relative_path: i.suggested_relative_path.trim(),
              })),
            }),
          }
        );
        setImportOpen(false);
        setInspected([]);
        setInspectNotice(null);
        onOpenTaskDrawer();
        return job;
      },
      {
        busyKey: 'import',
        successMsg: autoTriggered
          ? (job) => `校验通过，已自动提交 ${itemsToImport.length} 个解释器归档入库 (${job.id})`
          : undefined,
        infoMsg: autoTriggered ? undefined : (job) => `已提交 uv Python 增量上传任务 (${job.id})`,
        errorPrefix: '提交解释器入库失败',
      }
    );
  }

  async function handleInspectSources(sources: SourceRef[], meta?: { extractZip: boolean }) {
    setInspectNotice(null);
    const res = await runAction(
      () =>
        apiFetch<{ items: UvInspectItem[] }>('/api/v1/uv/inspect', {
          method: 'POST',
          body: JSON.stringify({ sources, extract_zip: meta?.extractZip ?? true }),
        }),
      {
        busyKey: 'inspect',
        errorPrefix: '解析解释器归档失败',
      }
    );
    if (!res) return;

    if (res.items.length === 0) {
      setInspectNotice('未识别到 .tar.gz / .tar.zst 解释器归档，请检查所选文件或压缩包');
      setInspected([]);
      return;
    }

    const allValid = res.items.every((i) => i.valid && Boolean(i.suggested_relative_path.trim()));
    if (autoImport && allValid) {
      await submitUvImport(res.items, true);
      return;
    }

    if (inspected.length > 0) {
      void cleanupTempSources(inspected.map((i) => ({ source: i.source, path: i.path })));
    }
    setInspected(res.items);
    if (autoImport && !allValid) {
      setInspectNotice('存在未能自动识别 +<tag>- 版本的归档，请核对 relative_path 后点击入库');
    }
  }

  const hasEmptyRelPath = inspected.some((i) => !i.suggested_relative_path.trim());

  async function handleImport() {
    await submitUvImport(inspected, false);
  }

  async function handleRemoveSelected() {
    if (!selectedRepo || !selectedHrefs.length) return;
    await runAction(
      async () => {
        await apiFetch(`/api/v1/uv/repositories/${encodeURIComponent(selectedRepo)}/remove`, {
          method: 'POST',
          body: JSON.stringify({ content_hrefs: selectedHrefs }),
        });
        setSelectedHrefs([]);
        void qc.invalidateQueries({ queryKey: ['uv-files', selectedRepo] });
      },
      {
        busyKey: 'remove-files',
        successMsg: '已移除选中文件并刷新 Publication',
        errorPrefix: '移除文件失败',
      }
    );
  }

  function confirmDeleteRepo() {
    if (!selectedRepo) return;
    const target = selectedRepo;
    modal.confirm({
      title: `确认删除 uv Python 仓库 ${target}？`,
      content: '将解绑 File Distribution 并删除该仓库。',
      okText: '确认删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () =>
        runAction(
          async () => {
            await apiFetch(`/api/v1/uv/repositories/${encodeURIComponent(target)}`, {
              method: 'DELETE',
            });
            setSelectedRepo('');
            void qc.invalidateQueries({ queryKey: ['uv-repos'] });
            void qc.invalidateQueries({ queryKey: ['system-overview'] });
          },
          {
            busyKey: 'delete-repo',
            successMsg: `已删除仓库 ${target}`,
            errorPrefix: `删除仓库 ${target} 失败`,
          }
        ),
    });
  }

  const { publicUrl } = usePublicEndpoints(overviewQuery.data?.public_url);
  const basePath = currentRepo?.base_path || selectedRepo || 'uv-python';
  const mirrorUrl = `${publicUrl}/pulp/content/${basePath}/`;

  const matrix = filesQuery.data?.matrix;
  const files = filesQuery.data?.files || [];
  const presentCount = matrix?.items.filter((i) => i.state === 'present').length ?? 0;
  const totalMatrixCount = matrix?.items.length ?? 0;

  const filteredMatrixItems = (matrix?.items || []).filter((item) => {
    if (matrixFilter === 'present') return item.state === 'present';
    if (matrixFilter === 'missing') return item.state !== 'present';
    return true;
  });

  const filteredFiles = files.filter(
    (f) => !debouncedFileSearch || f.relative_path.toLowerCase().includes(debouncedFileSearch.toLowerCase())
  );

  const matrixColumns: ColumnsType<UvMatrixItem> = [
    {
      title: '状态',
      dataIndex: 'state',
      width: 145,
      sorter: (a, b) => a.state.localeCompare(b.state),
      render: (state: UvMatrixItem['state']) =>
        state === 'present' ? (
          <Tag icon={<CheckCircleOutlined />} color="success">
            已就绪
          </Tag>
        ) : state === 'checksum_mismatch' ? (
          <Tag icon={<WarningOutlined />} color="warning">
            SHA256 不一致
          </Tag>
        ) : (
          <Tag icon={<CloseCircleOutlined />} color="error">
            缺失
          </Tag>
        ),
    },
    {
      title: 'Python 版本',
      key: 'ver',
      width: 120,
      sorter: (a, b) =>
        (a.python_version || a.minor_version || '').localeCompare(
          b.python_version || b.minor_version || ''
        ),
      render: (_: unknown, i) => (
        <strong className="tabular-nums">{i.python_version || i.minor_version || '-'}</strong>
      ),
    },
    {
      title: '架构 Triple',
      dataIndex: 'triple',
      width: 220,
      sorter: (a, b) => (a.triple || '').localeCompare(b.triple || ''),
      render: (t: string) => <span style={{ fontFamily: 'monospace' }}>{t || '-'}</span>,
    },
    {
      title: '期望路径 (relative_path)',
      dataIndex: 'relative_path',
      render: (p: string, item) => (
        <Space size={6} wrap>
          <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
            {p}
          </Typography.Text>
          {item.sha256 && (
            <Tooltip title={`SHA256: ${item.sha256}`}>
              <Tag style={{ fontFamily: 'monospace', fontSize: 11, marginInlineEnd: 0 }}>
                {item.sha256.slice(0, 8)}
              </Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '上游下载',
      key: 'url',
      width: 110,
      align: 'right',
      render: (_: unknown, item) =>
        item.url ? <CopyButton text={item.url} size="small" label="复制 URL" /> : '-',
    },
  ];

  const fileColumns: ColumnsType<StoredFile> = [
    {
      title: '路径 (relative_path)',
      dataIndex: 'relative_path',
      sorter: (a, b) => a.relative_path.localeCompare(b.relative_path),
      render: (p: string) => <span style={{ fontFamily: 'monospace' }}>{p}</span>,
    },
    {
      title: 'SHA256',
      dataIndex: 'sha256',
      sorter: (a, b) => a.sha256.localeCompare(b.sha256),
      render: (s: string) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {s}
        </Typography.Text>
      ),
    },
    {
      title: '下载链接',
      key: 'dl',
      width: 110,
      align: 'right',
      render: (_: unknown, f) => (
        <CopyButton text={`${mirrorUrl}${f.relative_path}`} size="small" label="复制 URL" />
      ),
    },
  ];

  const inspectColumns: ColumnsType<UvInspectItem> = [
    {
      title: '解析',
      dataIndex: 'valid',
      width: 130,
      render: (valid: boolean, row) =>
        valid ? (
          <Tag icon={<CheckCircleOutlined />} color="success">
            已解析
          </Tag>
        ) : (
          <Tooltip title={row.error || '需核对文件名与 relative_path'}>
            <Tag icon={<WarningOutlined />} color="warning">
              {row.error || '需核对'}
            </Tag>
          </Tooltip>
        ),
    },
    {
      title: '源文件名',
      dataIndex: 'filename',
      width: 220,
      ellipsis: true,
      render: (f: string) => (
        <Typography.Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>
          {f}
        </Typography.Text>
      ),
    },
    {
      title: 'Python 版本',
      dataIndex: 'python_version',
      width: 110,
      render: (v: string) => <strong className="tabular-nums">{v || '-'}</strong>,
    },
    {
      title: '目标 Triple',
      dataIndex: 'triple',
      width: 190,
      render: (t: string) => <span style={{ fontFamily: 'monospace' }}>{t || '-'}</span>,
    },
    {
      title: 'Pulp relative_path (可编辑)',
      key: 'rel',
      width: 290,
      render: (_: unknown, item, idx) => (
        <Input
          size="small"
          status={!item.suggested_relative_path.trim() ? 'error' : undefined}
          aria-label={`relative_path ${item.filename}`}
          value={item.suggested_relative_path}
          style={{ fontFamily: 'monospace' }}
          onChange={(e) => {
            const v = e.target.value;
            setInspected((prev) =>
              prev.map((row, rIdx) => (rIdx === idx ? { ...row, suggested_relative_path: v } : row))
            );
          }}
        />
      ),
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 95,
      align: 'right',
      render: (s: number) => <span className="tabular-nums">{formatBytes(s)}</span>,
    },
  ];

  return (
    <Flex vertical gap={16}>
      {reposQuery.isError && (
        <Alert
          type="error"
          showIcon
          title={`加载 uv Python 仓库列表失败: ${(reposQuery.error as Error).message}`}
        />
      )}

      <input
        ref={manifestInputRef}
        type="file"
        accept=".json,.txt"
        className="visually-hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleManifestUpload(f);
          e.target.value = '';
        }}
      />

      <RepoWorkspaceHeader
        title="uv Python 解释器镜像 (pulp_file)"
        repos={repos.map((r) => ({
          value: r.name,
          label: r.name,
          description: `/pulp/content/${r.base_path || r.name}/`,
          badge: r.ecosystem || r.pulp_labels?.ecosystem || 'file',
        }))}
        selectedRepo={selectedRepo}
        onSelectRepo={(v) => {
          setSelectedRepo(v);
          setSelectedHrefs([]);
        }}
        onCreateRepo={() => setInitOpen(true)}
        onDeleteRepo={confirmDeleteRepo}
        deleteLoading={isBusy('delete-repo')}
        onRefresh={() => {
          void reposQuery.refetch();
          if (selectedRepo) void filesQuery.refetch();
        }}
        refreshLoading={reposQuery.isFetching || filesQuery.isFetching}
        extraActions={
          <Button
            icon={<FileTextOutlined />}
            loading={isBusy('manifest-upload')}
            onClick={() => manifestInputRef.current?.click()}
          >
            导入目标清单
          </Button>
        }
        onOpenImport={() => setImportOpen(true)}
        importLabel="增量上传解释器"
        metrics={[
          {
            label: '镜像 URL (UV_PYTHON_INSTALL_MIRROR)',
            value: <code>{mirrorUrl}</code>,
            copyText: mirrorUrl,
          },
          {
            label: '托管解释器文件数',
            value: <span className="tabular-nums">{files.length} 个</span>,
          },
          {
            label: '目标清单覆盖度',
            value: matrix?.has_manifest ? (
              <span className="tabular-nums">
                {presentCount} / {totalMatrixCount} 已就绪
              </span>
            ) : (
              <Typography.Text type="secondary">未导入清单</Typography.Text>
            ),
          },
          {
            label: 'Publication 状态',
            value: currentRepo?.latest_publication ? (
              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                已发布
              </Tag>
            ) : (
              <Tag style={{ marginInlineEnd: 0 }}>待发布</Tag>
            ),
          },
        ]}
      />

      {!reposQuery.isLoading && repos.length === 0 ? (
        <Card size="small">
          <Empty description="暂无 uv Python 仓库，请先创建专属仓库">
            <Button type="primary" onClick={() => setInitOpen(true)}>
              新建 uv Python 仓库
            </Button>
          </Empty>
        </Card>
      ) : selectedRepo ? (
        <Card size="small">
          <Tabs
            activeKey={subTab}
            onChange={(k) => setSubTab(k as 'matrix' | 'files' | 'setup')}
            items={[
              {
                key: 'matrix',
                label: (
                  <Space size={6}>
                    <AppstoreOutlined />
                    <span>
                      版本覆盖矩阵 {matrix?.has_manifest ? `(${presentCount}/${totalMatrixCount})` : ''}
                    </span>
                  </Space>
                ),
                children: filesQuery.isError ? (
                  <Alert
                    type="error"
                    showIcon
                    title={`加载文件与覆盖矩阵失败: ${(filesQuery.error as Error).message}`}
                  />
                ) : !matrix?.has_manifest ? (
                  <Empty
                    description="尚未导入 download-metadata.json 或 manifest.txt 清单"
                    style={{ padding: '24px 0' }}
                  >
                    <Space>
                      <Button
                        icon={<FileTextOutlined />}
                        loading={isBusy('manifest-upload')}
                        onClick={() => manifestInputRef.current?.click()}
                      >
                        选择清单文件
                      </Button>
                      <Button
                        type="primary"
                        icon={<CloudUploadOutlined />}
                        onClick={() => setImportOpen(true)}
                      >
                        直接上传解释器压缩包
                      </Button>
                    </Space>
                  </Empty>
                ) : (
                  <Flex vertical gap={12}>
                    <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        清单: <code>{matrix.source_filename}</code> · 就绪{' '}
                        <strong className="tabular-nums">{presentCount}</strong> /{' '}
                        <span className="tabular-nums">{totalMatrixCount}</span>
                      </Typography.Text>
                      <Segmented<'all' | 'present' | 'missing'>
                        size="small"
                        value={matrixFilter}
                        onChange={setMatrixFilter}
                        options={[
                          { value: 'all', label: `全部 (${totalMatrixCount})` },
                          { value: 'present', label: `已就绪 (${presentCount})` },
                          { value: 'missing', label: `缺失/异常 (${totalMatrixCount - presentCount})` },
                        ]}
                      />
                    </Flex>
                    <Table<UvMatrixItem>
                      size="small"
                      rowKey={(r) => `${r.relative_path}-${r.key}`}
                      loading={filesQuery.isLoading || filesQuery.isFetching}
                      columns={matrixColumns}
                      dataSource={filteredMatrixItems}
                      pagination={{ pageSize: 50, showSizeChanger: true }}
                      scroll={{ x: 'max-content' }}
                    />
                  </Flex>
                ),
              },
              {
                key: 'files',
                label: (
                  <Space size={6}>
                    <FolderOpenOutlined />
                    <span>托管文件树 ({files.length})</span>
                  </Space>
                ),
                children: (
                  <Flex vertical gap={12}>
                    {filesQuery.isError && (
                      <Alert
                        type="error"
                        showIcon
                        title={`加载托管文件列表失败: ${(filesQuery.error as Error).message}`}
                      />
                    )}
                    <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                      <Input.Search
                        allowClear
                        placeholder="按路径或版本过滤 (如 3.12 / x86_64)..."
                        value={fileSearch}
                        onChange={(e) => setFileSearch(e.target.value)}
                        style={{ width: 280 }}
                      />
                      {selectedHrefs.length > 0 && (
                        <Popconfirm
                          title={`确认移除选中的 ${selectedHrefs.length} 个文件？`}
                          okText="确认移除"
                          okButtonProps={{ danger: true, loading: isBusy('remove-files') }}
                          cancelText="取消"
                          onConfirm={() => void handleRemoveSelected()}
                        >
                          <Button danger icon={<DeleteOutlined />} loading={isBusy('remove-files')}>
                            移除选中 ({selectedHrefs.length})
                          </Button>
                        </Popconfirm>
                      )}
                    </Flex>

                    <Table<StoredFile>
                      size="small"
                      rowKey="pulp_href"
                      loading={filesQuery.isLoading || filesQuery.isFetching}
                      columns={fileColumns}
                      dataSource={filteredFiles}
                      scroll={{ x: 'max-content' }}
                      rowSelection={{
                        selectedRowKeys: selectedHrefs,
                        onChange: (keys) => setSelectedHrefs(keys.map(String)),
                      }}
                      pagination={{ pageSize: 50, showSizeChanger: false }}
                      locale={{ emptyText: '暂无解释器文件' }}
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
                        title: 'uv 解释器离线镜像环境变量 (末尾斜杠不可省略)',
                        description: 'uv 会按 UV_PYTHON_INSTALL_MIRROR + <tag>/<filename> 拼接下载地址',
                        code: `export UV_PYTHON_INSTALL_MIRROR="${mirrorUrl}"\nuv python install 3.12`,
                        probeUrl: `/pulp/content/${basePath}/PULP_MANIFEST`,
                      },
                    ]}
                  />
                ),
              },
            ]}
          />
        </Card>
      ) : null}

      <Modal
        title={`增量上传 Python 解释器归档到 ${selectedRepo}`}
        open={importOpen}
        onCancel={closeImportModal}
        footer={null}
        width={980}
        destroyOnHidden
      >
        <Flex vertical gap={16} style={{ paddingTop: 8 }}>
          <FileSourcePicker
            accept=".tar.gz,.tar.zst,.zip"
            ecosystem="uv"
            packageExtensions=".tar.gz,.tar.zst"
            allowZipExtract
            autoImport={autoImport}
            onAutoImportChange={setAutoImport}
            disabled={isBusy('inspect') || isBusy('import')}
            actionLabel="解析路径与版本"
            onSelectSources={handleInspectSources}
          />

          {inspectNotice && <Alert type="warning" showIcon title={inspectNotice} />}

          {inspected.length > 0 && (
            <Card
              size="small"
              title={`已解析 ${inspected.length} 个归档（可微调 relative_path）`}
              extra={
                <Space>
                  <Button size="small" onClick={clearInspected}>
                    清空
                  </Button>
                  <Button
                    type="primary"
                    size="small"
                    icon={<CloudUploadOutlined />}
                    loading={isBusy('import')}
                    disabled={hasEmptyRelPath}
                    onClick={() => void handleImport()}
                  >
                    增量入库并发布 ({inspected.length})
                  </Button>
                </Space>
              }
            >
              <Table<UvInspectItem>
                size="small"
                rowKey="path"
                columns={inspectColumns}
                dataSource={inspected}
                pagination={false}
                scroll={{ x: 'max-content', y: 280 }}
              />
            </Card>
          )}
        </Flex>
      </Modal>

      <CreateRepoModal
        open={initOpen}
        onClose={() => setInitOpen(false)}
        title="新建 uv Python 仓库"
        defaultName="uv-python"
        loading={isBusy('init-repo')}
        onSubmit={handleInitRepo}
      />
    </Flex>
  );
}
