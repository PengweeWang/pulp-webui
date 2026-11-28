import { useState } from 'react';
import { ApiOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Row, Space, Typography } from 'antd';
import { apiFetch } from '../api/client';
import type { ConfigSnippet } from '../types/api';
import { CopyButton } from './CopyButton';

export function ClientSetupPanel({ snippets }: { snippets: ConfigSnippet[] }) {
  const [probeState, setProbeState] = useState<
    Record<string, { loading: boolean; ok?: boolean; status_code?: number; error?: string }>
  >({});

  async function probe(url: string) {
    setProbeState((prev) => ({ ...prev, [url]: { loading: true } }));
    try {
      const res = await apiFetch<{ url: string; status_code: number; ok: boolean; error?: string }>(
        '/api/v1/system/probe',
        {
          method: 'POST',
          body: JSON.stringify({ url }),
        }
      );
      setProbeState((prev) => ({ ...prev, [url]: { loading: false, ...res } }));
    } catch (err) {
      setProbeState((prev) => ({
        ...prev,
        [url]: {
          loading: false,
          ok: false,
          error: err instanceof Error ? err.message : '探测失败',
        },
      }));
    }
  }

  return (
    <Row gutter={[16, 16]}>
      {snippets.map((s) => {
        const ps = s.probeUrl ? probeState[s.probeUrl] : undefined;
        return (
          <Col xs={24} lg={12} key={s.title}>
            <Card
              size="small"
              type="inner"
              title={
                <div>
                  <div>{s.title}</div>
                  {s.description && (
                    <Typography.Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>
                      {s.description}
                    </Typography.Text>
                  )}
                </div>
              }
              extra={
                <Space size="small">
                  {s.probeUrl && (
                    <Button
                      size="small"
                      icon={<ApiOutlined />}
                      loading={ps?.loading}
                      onClick={() => void probe(s.probeUrl!)}
                    >
                      测试连接
                    </Button>
                  )}
                  <CopyButton text={s.code} label="复制" />
                </Space>
              }
              style={{ height: '100%' }}
            >
              <pre className="pulp-code-block">
                <code>{s.code}</code>
              </pre>
              {ps && !ps.loading && (
                <Alert
                  style={{ marginTop: 10 }}
                  showIcon
                  type={ps.ok ? 'success' : 'error'}
                  title={
                    ps.ok
                      ? `连接正常 (HTTP ${ps.status_code})`
                      : `连接失败 (HTTP ${ps.status_code || 0}${ps.error ? `: ${ps.error}` : ''})`
                  }
                />
              )}
            </Card>
          </Col>
        );
      })}
    </Row>
  );
}
