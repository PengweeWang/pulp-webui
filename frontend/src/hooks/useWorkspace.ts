import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { App as AntdApp } from 'antd';
import type { Job } from '../types/api';

export const ECOSYSTEM_LABELS: Record<string, string> = {
  deb: 'Ubuntu APT',
  pypi: 'PyPI 仓库',
  uv: 'uv Python 镜像',
  conda: 'Conda 频道',
  docker: '容器镜像',
  system: '系统维护',
};

export function getEcosystemLabel(ecosystem: string): string {
  return ECOSYSTEM_LABELS[ecosystem] || ecosystem;
}

/** Provide unified AntD error/success feedback and per-key busy tracking for async actions. */
export function useActionFeedback() {
  const { message, modal } = AntdApp.useApp();
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});

  const isBusy = useCallback((key: string) => Boolean(busyKeys[key]), [busyKeys]);

  const runAction = useCallback(
    async <T,>(
      fn: () => Promise<T>,
      options?: {
        busyKey?: string;
        successMsg?: string | ((res: T) => string);
        infoMsg?: string | ((res: T) => string);
        errorPrefix?: string;
      }
    ): Promise<T | undefined> => {
      const bk = options?.busyKey;
      if (bk) setBusyKeys((prev) => ({ ...prev, [bk]: true }));
      try {
        const res = await fn();
        if (options?.successMsg) {
          const text =
            typeof options.successMsg === 'function' ? options.successMsg(res) : options.successMsg;
          message.success(text);
        }
        if (options?.infoMsg) {
          const text =
            typeof options.infoMsg === 'function' ? options.infoMsg(res) : options.infoMsg;
          message.info(text);
        }
        return res;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return undefined;
        }
        const detail = err instanceof Error ? err.message : '操作失败';
        message.error(options?.errorPrefix ? `${options.errorPrefix}: ${detail}` : detail);
        return undefined;
      } finally {
        if (bk) {
          setBusyKeys((prev) => {
            const next = { ...prev };
            delete next[bk];
            return next;
          });
        }
      }
    },
    [message]
  );

  return { runAction, isBusy, message, modal };
}

/** Debounce a rapidly changing value such as a search input. */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** Auto-select a valid repository from the list using an optional preference predicate. */
export function useRepoSelection<T extends { name: string }>(
  repos: T[],
  preferredFn?: (r: T) => boolean
) {
  const [selectedRepo, setSelectedRepo] = useState('');

  useEffect(() => {
    if (repos.length === 0) {
      if (selectedRepo) setSelectedRepo('');
      return;
    }
    if (!selectedRepo || !repos.some((r) => r.name === selectedRepo)) {
      const preferred = (preferredFn ? repos.find(preferredFn) : undefined) || repos[0];
      setSelectedRepo(preferred.name);
    }
  }, [repos, selectedRepo, preferredFn]);

  return [selectedRepo, setSelectedRepo] as const;
}

/** Invalidate target query keys + system overview whenever a matching SSE job completes. */
export function useInvalidateOnJob(
  activeJobs: Job[],
  ecosystem: string,
  queryKeys: readonly unknown[][]
) {
  const qc = useQueryClient();
  const lastCompletedId = activeJobs.find(
    (j) => j.ecosystem === ecosystem && j.status === 'completed'
  )?.id;

  useEffect(() => {
    if (!lastCompletedId) return;
    void qc.invalidateQueries({ queryKey: ['system-overview'] });
    for (const qk of queryKeys) {
      void qc.invalidateQueries({ queryKey: qk });
    }
  }, [lastCompletedId, qc]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Safely derive hostname and host from Pulp public_url (supports 'auto' -> current origin). */
export function usePublicEndpoints(rawUrl?: string, fallbackUrl = 'http://127.0.0.1:18086') {
  return useMemo(() => {
    const trimmed = (rawUrl || '').trim();
    const effective =
      trimmed.toLowerCase() === 'auto' && typeof window !== 'undefined'
        ? window.location.origin
        : trimmed || fallbackUrl;
    const publicUrl = effective.replace(/\/+$/, '');
    try {
      const u = new URL(publicUrl);
      return { publicUrl, hostname: u.hostname, host: u.host };
    } catch {
      return { publicUrl, hostname: '127.0.0.1', host: '127.0.0.1:18086' };
    }
  }, [rawUrl, fallbackUrl]);
}
