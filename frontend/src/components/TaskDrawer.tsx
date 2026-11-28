import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  LoadingOutlined,
} from '@ant-design/icons';
import { Alert, Card, Collapse, Flex, Progress, Space, Tag, Typography } from 'antd';
import { formatDuration, formatTime } from '../api/client';
import { getEcosystemLabel } from '../hooks/useWorkspace';
import type { Job } from '../types/api';

export function JobStatusBadge({ status }: { status: Job['status'] }) {
  if (status === 'completed') {
    return (
      <Tag icon={<CheckCircleOutlined />} color="success">
        已完成
      </Tag>
    );
  }
  if (status === 'failed') {
    return (
      <Tag icon={<CloseCircleOutlined />} color="error">
        失败
      </Tag>
    );
  }
  if (status === 'running') {
    return (
      <Tag icon={<LoadingOutlined spin />} color="processing">
        执行中
      </Tag>
    );
  }
  return (
    <Tag icon={<ClockCircleOutlined />} color="default">
      排队中
    </Tag>
  );
}

export function JobCard({ job }: { job: Job }) {
  const duration =
    job.status === 'completed' || job.status === 'failed'
      ? formatDuration(job.created_at, job.updated_at)
      : null;

  const result = job.result as Record<string, unknown> | null;
  const uploadedCount =
    typeof result?.uploaded_count === 'number'
      ? result.uploaded_count
      : typeof result?.pushed_count === 'number'
        ? result.pushed_count
        : typeof result?.added === 'number'
          ? result.added
          : null;
  const skippedCount =
    typeof result?.skipped_count === 'number'
      ? result.skipped_count
      : typeof result?.skipped === 'number'
        ? result.skipped
        : null;
  const failedCount = typeof result?.failed_count === 'number' ? result.failed_count : null;
  const failedItems = Array.isArray(result?.failed) ? result.failed : [];

  return (
    <Card size="small">
      <Flex justify="space-between" align="flex-start" wrap="wrap" gap={8}>
        <div style={{ minWidth: 0, width: '100%' }}>
          <Flex align="center" wrap="wrap" gap={6} style={{ marginBottom: 4 }}>
            <JobStatusBadge status={job.status} />
            <Tag style={{ marginInlineEnd: 0 }}>{getEcosystemLabel(job.ecosystem)}</Tag>
            <Typography.Text
              strong
              ellipsis={{ tooltip: job.title }}
              style={{ flex: 1, minWidth: 120 }}
            >
              {job.title}
            </Typography.Text>
          </Flex>
          <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {job.current_step}
              {job.total_items > 0 ? ` (${job.processed_items}/${job.total_items})` : ''}
              {' · '}
              {formatTime(job.updated_at)}
              {duration ? ` · 耗时 ${duration}` : ''}
            </Typography.Text>
            {(uploadedCount !== null || skippedCount !== null || failedCount !== null) && (
              <Space size={4} wrap>
                {uploadedCount !== null && (
                  <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    入库 {uploadedCount}
                  </Tag>
                )}
                {skippedCount !== null && skippedCount > 0 && (
                  <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>跳过 {skippedCount}</Tag>
                )}
                {failedCount !== null && failedCount > 0 && (
                  <Tag color="error" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                    失败 {failedCount}
                  </Tag>
                )}
              </Space>
            )}
          </Flex>
        </div>
      </Flex>

      <Progress
        size="small"
        percent={job.status === 'queued' ? 15 : job.progress}
        status={
          job.status === 'failed'
            ? 'exception'
            : job.status === 'completed'
              ? 'success'
              : 'active'
        }
        style={{ marginTop: 8, marginBottom: 4 }}
      />

      {job.error && (
        <Alert type="error" showIcon title={job.error} style={{ marginTop: 8 }} />
      )}

      {failedItems.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 8 }}
          title={`部分包处理失败 (${failedItems.length} 项)`}
          description={
            <pre className="pulp-log-viewer" style={{ marginTop: 6, maxHeight: 120 }}>
              {failedItems.map((f) => JSON.stringify(f)).join('\n')}
            </pre>
          }
        />
      )}

      <Collapse
        size="small"
        ghost
        defaultActiveKey={job.status === 'running' || job.status === 'failed' ? ['logs'] : []}
        items={[
          {
            key: 'logs',
            label: (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                日志 ({job.logs.length})
              </Typography.Text>
            ),
            children: (
              <pre className="pulp-log-viewer">
                {job.logs.length === 0 ? '暂无日志输出' : job.logs.join('\n')}
              </pre>
            ),
          },
        ]}
      />
    </Card>
  );
}
