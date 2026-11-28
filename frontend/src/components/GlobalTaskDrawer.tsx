import { Button, Drawer, Empty, Flex, Space, Tag } from 'antd';
import type { StreamStatus } from '../api/client';
import type { Job } from '../types/api';
import { JobCard } from './TaskDrawer';

interface GlobalTaskDrawerProps {
  open: boolean;
  onClose: () => void;
  jobs: Job[];
  streamStatus?: StreamStatus;
  onOpenFullTasks: () => void;
}

export function GlobalTaskDrawer({
  open,
  onClose,
  jobs,
  streamStatus = 'open',
  onOpenFullTasks,
}: GlobalTaskDrawerProps) {
  return (
    <Drawer
      title={
        <Space size={8}>
          <span>实时任务监控</span>
          <Tag
            color={
              streamStatus === 'open'
                ? 'success'
                : streamStatus === 'reconnecting'
                  ? 'warning'
                  : 'processing'
            }
            style={{ marginInlineEnd: 0, fontSize: 11 }}
          >
            {streamStatus === 'open'
              ? 'SSE 在线'
              : streamStatus === 'reconnecting'
                ? '重连中'
                : '连接中'}
          </Tag>
        </Space>
      }
      size={540}
      open={open}
      onClose={onClose}
      extra={
        <Button
          type="link"
          size="small"
          onClick={() => {
            onClose();
            onOpenFullTasks();
          }}
        >
          完整记录
        </Button>
      }
    >
      {!jobs.length ? (
        <Empty description="暂无最近后台任务" style={{ marginTop: 48 }} />
      ) : (
        <Flex vertical gap={12}>
          {jobs.slice(0, 15).map((job) => (
            <JobCard key={job.id} job={job} />
          ))}
        </Flex>
      )}
    </Drawer>
  );
}
