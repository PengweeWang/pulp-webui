import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftOutlined,
  CloudUploadOutlined,
  FileOutlined,
  FileZipOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  InboxOutlined,
  LoadingOutlined,
  ReloadOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Checkbox,
  Flex,
  Input,
  Progress,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { apiFetch, cleanupTempSources, formatBytes, formatTime, uploadBatchFiles } from '../api/client';
import type {
  EcosystemUploadKind,
  ImportDirListing,
  SourceRef,
  StagingEntry,
  ZipExtractStats,
} from '../types/api';

interface FileSourcePickerProps {
  accept?: string;
  ecosystem?: EcosystemUploadKind;
  packageExtensions?: string;
  allowFolder?: boolean;
  allowZipExtract?: boolean;
  defaultExtractZip?: boolean;
  autoImport?: boolean;
  onAutoImportChange?: (checked: boolean) => void;
  singleFile?: boolean;
  disabled?: boolean;
  actionLabel?: string;
  onSelectSources: (
    sources: SourceRef[],
    meta?: { extractZip: boolean; zipStats?: ZipExtractStats }
  ) => Promise<void> | void;
}

function isOsJunkFile(file: File): boolean {
  const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(
    /\\/g,
    '/'
  );
  const segments = rel.split('/').filter(Boolean);
  return segments.some(
    (seg) =>
      seg === '__MACOSX' ||
      seg.startsWith('._') ||
      seg === '.DS_Store' ||
      seg.toLowerCase() === 'thumbs.db' ||
      seg.startsWith('.')
  );
}

function matchesAccept(filename: string, accept?: string): boolean {
  if (!accept) return true;
  const exts = accept
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (exts.length === 0) return true;
  const lower = filename.toLowerCase();
  return exts.some((ext) => lower.endsWith(ext));
}

export function FileSourcePicker({
  accept,
  ecosystem,
  packageExtensions,
  allowFolder = true,
  allowZipExtract = false,
  defaultExtractZip,
  autoImport = false,
  onAutoImportChange,
  singleFile = false,
  disabled = false,
  actionLabel = '解析所选文件',
  onSelectSources,
}: FileSourcePickerProps) {
  const [tab, setTab] = useState<'upload' | 'import'>('upload');
  const [extractZip, setExtractZip] = useState(
    defaultExtractZip ?? allowZipExtract
  );
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'extracting' | 'inspecting'>('idle');
  const [phaseDetail, setPhaseDetail] = useState<string>('');
  const [uploadPct, setUploadPct] = useState(0);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [zipNotice, setZipNotice] = useState<string | null>(null);
  const [ignoredCount, setIgnoredCount] = useState(0);

  const [importPath, setImportPath] = useState('');
  const [importSearch, setImportSearch] = useState('');
  const [selectedImportPaths, setSelectedImportPaths] = useState<string[]>([]);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const importQuery = useQuery({
    queryKey: ['import-dir', importPath],
    queryFn: () =>
      apiFetch<ImportDirListing>(
        `/api/v1/staging/import-dir?path=${encodeURIComponent(importPath)}`
      ),
    enabled: tab === 'import',
  });

  const busy = phase !== 'idle';

  async function handleFiles(files: FileList | File[]) {
    const rawArr = Array.from(files).filter((f) => !isOsJunkFile(f));
    if (!rawArr.length || disabled || busy) return;

    const effectiveExtract = allowZipExtract && extractZip;
    const effectiveAccept =
      effectiveExtract && accept && !accept.toLowerCase().includes('.zip')
        ? `${accept},.zip`
        : accept;

    const matched = rawArr.filter((f) => matchesAccept(f.name, effectiveAccept));
    const skipped = rawArr.length - matched.length;
    setIgnoredCount(skipped);
    setZipNotice(null);

    if (matched.length === 0) {
      setUploadErr(`所选文件均不符合格式要求 (${effectiveAccept || '任意'})`);
      if (folderInputRef.current) folderInputRef.current.value = '';
      return;
    }

    const picked = singleFile ? [matched[0]] : matched;
    const totalPickedBytes = picked.reduce((sum, f) => sum + f.size, 0);
    setUploadErr(null);
    setPhase('uploading');
    setPhaseDetail(`准备上传 ${picked.length} 个文件 (${formatBytes(totalPickedBytes)})...`);
    setUploadPct(0);

    const ac = new AbortController();
    abortRef.current = ac;
    let uploadedRefs: SourceRef[] = [];

    try {
      const uploadRes = await uploadBatchFiles(picked, {
        extractZip: effectiveExtract,
        ecosystem,
        allowedExtensions: packageExtensions,
        onProgress: setUploadPct,
        onPhaseChange: (nextPhase, detail) => {
          setPhase(nextPhase);
          if (detail) setPhaseDetail(detail);
        },
        signal: ac.signal,
      });

      uploadedRefs = uploadRes.files;
      const zstats = uploadRes.zip_stats;

      if (zstats && zstats.archives_extracted > 0) {
        if (uploadedRefs.length === 0) {
          setUploadErr(
            `已解压 ${zstats.archives_extracted} 个 .zip 压缩包，但未发现符合 ${packageExtensions || accept} 的软件包` +
              (zstats.ignored_files > 0 ? `（已跳过 ${zstats.ignored_files} 个无关文件）` : '')
          );
          return;
        }
        setZipNotice(
          `已自动解压 ${zstats.archives_extracted} 个 .zip，提取 ${zstats.extracted_files} 个待导入文件` +
            (zstats.ignored_files > 0 ? `（自动忽略 ${zstats.ignored_files} 个无关/隐藏文件）` : '')
        );
      }

      if (uploadedRefs.length === 0) {
        setUploadErr('未上传任何有效软件包');
        return;
      }

      setPhase('inspecting');
      setPhaseDetail(`正在校验与解析 ${uploadedRefs.length} 个软件包元数据...`);
      await onSelectSources(uploadedRefs, {
        extractZip: effectiveExtract,
        zipStats: zstats,
      });
    } catch (err) {
      if (uploadedRefs.length > 0) {
        void cleanupTempSources(uploadedRefs);
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        setUploadErr('上传已取消');
      } else {
        setUploadErr(err instanceof Error ? err.message : '上传或解析失败');
      }
    } finally {
      abortRef.current = null;
      setPhase('idle');
      setPhaseDetail('');
      if (folderInputRef.current) folderInputRef.current.value = '';
    }
  }

  async function handleConfirmImportSelection() {
    if (!selectedImportPaths.length) return;
    setUploadErr(null);
    setZipNotice(null);
    setPhase('inspecting');
    setPhaseDetail('正在扫描中转目录并解析所选文件（含 .zip 自动临时解压）...');
    try {
      await onSelectSources(
        selectedImportPaths.map((p) => ({ source: 'import' as const, path: p })),
        { extractZip: allowZipExtract && extractZip }
      );
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : '解析失败');
    } finally {
      setPhase('idle');
      setPhaseDetail('');
    }
  }

  const goParent = () => {
    if (!importPath) return;
    const parts = importPath.split('/').filter(Boolean);
    parts.pop();
    setImportPath(parts.join('/'));
    setSelectedImportPaths([]);
  };

  const entries = useMemo(() => {
    const list = importQuery.data?.entries || [];
    const q = importSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter((e) => e.name.toLowerCase().includes(q));
  }, [importQuery.data?.entries, importSearch]);

  const columns: ColumnsType<StagingEntry> = [
    {
      title: '名称',
      dataIndex: 'name',
      sorter: (a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name),
      render: (_: string, entry) =>
        entry.is_dir ? (
          <Button
            type="link"
            size="small"
            icon={<FolderOutlined />}
            style={{ padding: 0 }}
            onClick={() => {
              setImportPath(entry.path);
              setImportSearch('');
              setSelectedImportPaths([]);
            }}
          >
            {entry.name}/
          </Button>
        ) : (
          <Space size={6}>
            {entry.name.toLowerCase().endsWith('.zip') ? (
              <FileZipOutlined style={{ opacity: 0.7 }} />
            ) : (
              <FileOutlined style={{ opacity: 0.6 }} />
            )}
            <span style={{ fontFamily: 'monospace' }}>{entry.name}</span>
          </Space>
        ),
    },
    {
      title: '类型',
      dataIndex: 'is_dir',
      width: 85,
      render: (isDir: boolean, entry) =>
        isDir ? (
          <Tag color="blue">目录</Tag>
        ) : entry.name.toLowerCase().endsWith('.zip') ? (
          <Tag color="cyan">ZIP</Tag>
        ) : (
          <Tag>文件</Tag>
        ),
    },
    {
      title: '修改时间',
      dataIndex: 'mtime',
      width: 165,
      defaultSortOrder: 'descend',
      sorter: (a, b) => a.mtime - b.mtime,
      render: (mtime: number) => (
        <span className="tabular-nums" style={{ fontSize: 12 }}>
          {mtime ? formatTime(new Date(mtime * 1000).toISOString()) : '-'}
        </span>
      ),
    },
    {
      title: '大小',
      dataIndex: 'size',
      width: 100,
      align: 'right',
      sorter: (a, b) => a.size - b.size,
      render: (size: number, entry) => (
        <span className="tabular-nums">{entry.is_dir ? '-' : formatBytes(size)}</span>
      ),
    },
  ];

  const folderAcceptLabel = packageExtensions || accept || '目标文件';

  return (
    <div>
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as 'upload' | 'import')}
        size="small"
        items={[
          {
            key: 'upload',
            label: (
              <Space size={6}>
                <CloudUploadOutlined />
                <span>浏览器上传</span>
              </Space>
            ),
            children: (
              <Flex vertical gap={12}>
                <Upload.Dragger
                  multiple={!singleFile}
                  accept={accept}
                  disabled={disabled || busy}
                  showUploadList={false}
                  beforeUpload={(file, fileList) => {
                    if (file === fileList[0]) {
                      queueMicrotask(() => void handleFiles(fileList));
                    }
                    return false;
                  }}
                >
                  <p className="ant-upload-drag-icon">
                    <InboxOutlined />
                  </p>
                  <p className="ant-upload-text">
                    {singleFile
                      ? '拖拽或点击选择单个归档文件'
                      : allowZipExtract
                        ? '拖拽或点击选择软件包 / .zip 压缩包（支持批量或直接拖入多包）'
                        : '拖拽或点击选择文件（支持批量）'}
                  </p>
                  <p className="ant-upload-hint">
                    {allowZipExtract
                      ? `支持 ${accept || '目标格式'} · .zip 上传后自动解压（含 >32 MiB 分片压缩包与嵌套目录）`
                      : `单文件超过 32 MiB 自动分片上传 · 支持 ${accept || '任意格式'}`}
                  </p>
                </Upload.Dragger>

                <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                  <Space wrap size={[12, 8]}>
                    {allowFolder && !singleFile && (
                      <>
                        <input
                          ref={folderInputRef}
                          type="file"
                          // @ts-expect-error webkitdirectory is non-standard but widely supported
                          webkitdirectory=""
                          multiple
                          className="visually-hidden"
                          onChange={(e) => {
                            if (e.target.files) void handleFiles(e.target.files);
                          }}
                        />
                        <Button
                          size="small"
                          icon={<FolderOpenOutlined />}
                          disabled={disabled || busy}
                          onClick={() => folderInputRef.current?.click()}
                        >
                          选择文件夹 (自动过滤 {folderAcceptLabel})
                        </Button>
                      </>
                    )}
                    {allowZipExtract && (
                      <Checkbox
                        checked={extractZip}
                        disabled={disabled || busy}
                        onChange={(e) => setExtractZip(e.target.checked)}
                      >
                        自动解压 .zip 压缩包
                      </Checkbox>
                    )}
                    {onAutoImportChange && (
                      <Checkbox
                        checked={autoImport}
                        disabled={disabled || busy}
                        onChange={(e) => onAutoImportChange(e.target.checked)}
                      >
                        全部校验通过时自动立即入库
                      </Checkbox>
                    )}
                  </Space>

                  {phase === 'uploading' && (
                    <Button
                      size="small"
                      danger
                      icon={<StopOutlined />}
                      onClick={() => abortRef.current?.abort()}
                    >
                      取消上传
                    </Button>
                  )}
                </Flex>

                {busy && (
                  <Flex vertical gap={6}>
                    {phase === 'uploading' ? (
                      <Progress percent={uploadPct} size="small" status="active" />
                    ) : (
                      <Progress percent={100} size="small" status="active" showInfo={false} />
                    )}
                    <Space size={8}>
                      <Spin indicator={<LoadingOutlined spin />} size="small" />
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {phaseDetail || '处理中...'}
                      </Typography.Text>
                    </Space>
                  </Flex>
                )}

                {zipNotice && <Alert type="success" showIcon title={zipNotice} />}
                {ignoredCount > 0 && (
                  <Alert
                    type="info"
                    showIcon
                    title={`已自动过滤所选目录内 ${ignoredCount} 个非目标格式文件`}
                  />
                )}
              </Flex>
            ),
          },
          {
            key: 'import',
            label: (
              <Space size={6}>
                <FolderOpenOutlined />
                <span>服务端中转目录 (/import)</span>
              </Space>
            ),
            children: (
              <Flex vertical gap={10}>
                <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                  <Space wrap size="small">
                    <Button
                      size="small"
                      icon={<ArrowLeftOutlined />}
                      disabled={!importPath}
                      onClick={goParent}
                    >
                      返回上级
                    </Button>
                    <Tag style={{ fontFamily: 'monospace', marginInlineEnd: 0 }}>
                      /{importPath}
                    </Tag>
                    <Input.Search
                      size="small"
                      allowClear
                      placeholder="按文件名过滤..."
                      value={importSearch}
                      onChange={(e) => setImportSearch(e.target.value)}
                      style={{ width: 170 }}
                    />
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      loading={importQuery.isFetching}
                      onClick={() => void importQuery.refetch()}
                    >
                      刷新
                    </Button>
                  </Space>

                  <Button
                    type="primary"
                    size="small"
                    disabled={disabled || busy || selectedImportPaths.length === 0}
                    loading={disabled || phase === 'inspecting'}
                    onClick={() => void handleConfirmImportSelection()}
                  >
                    {autoImport ? `扫描并自动入库 (${selectedImportPaths.length})` : `${actionLabel} (${selectedImportPaths.length})`}
                  </Button>
                </Flex>

                {allowZipExtract && (
                  <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                    <Space wrap size={[12, 6]}>
                      <Checkbox
                        checked={extractZip}
                        disabled={disabled || busy}
                        onChange={(e) => setExtractZip(e.target.checked)}
                      >
                        选中的目录/ZIP 自动临时解压提取软件包
                      </Checkbox>
                      {onAutoImportChange && (
                        <Checkbox
                          checked={autoImport}
                          disabled={disabled || busy}
                          onChange={(e) => onAutoImportChange(e.target.checked)}
                        >
                          全部有效时自动入库
                        </Checkbox>
                      )}
                    </Space>
                  </Flex>
                )}

                {importQuery.isError ? (
                  <Alert
                    type="error"
                    showIcon
                    title={`无法读取中转目录: ${(importQuery.error as Error).message}`}
                    action={
                      <Button size="small" onClick={() => void importQuery.refetch()}>
                        重试
                      </Button>
                    }
                  />
                ) : (
                  <Table<StagingEntry>
                    size="small"
                    rowKey="path"
                    loading={importQuery.isFetching}
                    columns={columns}
                    dataSource={entries}
                    pagination={false}
                    scroll={{ x: 'max-content', y: 260 }}
                    rowSelection={{
                      type: singleFile ? 'radio' : 'checkbox',
                      selectedRowKeys: selectedImportPaths,
                      getCheckboxProps: (record) => ({
                        disabled: singleFile && record.is_dir,
                      }),
                      onChange: (keys) => setSelectedImportPaths(keys.map(String)),
                    }}
                    locale={{ emptyText: '中转目录当前路径为空，请将离线包或 .zip 拷贝至宿主机挂载目录' }}
                  />
                )}
              </Flex>
            ),
          },
        ]}
      />

      {uploadErr && (
        <Alert type="error" showIcon title={uploadErr} style={{ marginTop: 10 }} />
      )}
    </div>
  );
}
