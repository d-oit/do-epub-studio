import {
  Component,
  Suspense,
  use,
  useState,
  useCallback,
  useRef,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { createTraceId } from '@do-epub-studio/shared';
import { useTranslation } from '../../hooks/useTranslation';
import type { TranslationKeys } from '../../i18n';
import {
  fetchAuditLogs,
  invalidateAuditLogCache,
  type AuditLogFilters,
} from '../../lib/data-cache';
import { useAuthStore } from '../../stores/auth';
import type { AuditLogResponse } from '@do-epub-studio/shared';
import { LocaleSwitcher } from '../../components/LocaleSwitcher';
import { Spinner } from '@do-epub-studio/ui';
import { logClientEvent } from '../../lib/client-logger';
import { formatDateTime } from '../../lib/i18n-format';
import { Breadcrumb } from '../../components/navigation';

/** Admin route paths (constants avoid i18next/no-literal-string in JSX). */
const AUDIT_ROUTES = { admin: '/admin', books: '/admin/books' } as const;

const PAGE_SIZE = 50;
const ENTITY_TYPE_OPTIONS: Array<{ value: string; labelKey: TranslationKeys }> = [
  { value: '', labelKey: 'admin.audit.entityType.all' },
  { value: 'book', labelKey: 'admin.audit.entityType.book' },
  { value: 'grant', labelKey: 'admin.audit.entityType.grant' },
  { value: 'session', labelKey: 'admin.audit.entityType.session' },
  { value: 'comment', labelKey: 'admin.audit.entityType.comment' },
  { value: 'user', labelKey: 'admin.audit.entityType.user' },
  { value: 'highlight', labelKey: 'admin.audit.entityType.highlight' },
  { value: 'bookmark', labelKey: 'admin.audit.entityType.bookmark' },
];

interface AuditTableProps {
  data: { entries: AuditLogResponse[]; total: number };
  page: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}

function AuditTable({ data, page, total, onPrev, onNext }: AuditTableProps) {
  const { t } = useTranslation();
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const renderPaginationInfo = () => {
    if (total === 0) return t('admin.audit.paginationInfoZero');
    const start = (page - 1) * PAGE_SIZE + 1;
    const end = Math.min((page - 1) * PAGE_SIZE + data.entries.length, total);
    return t('admin.audit.paginationInfo')
      .replace('{start}', String(start))
      .replace('{end}', String(end))
      .replace('{total}', String(total));
  };

  if (data.entries.length === 0) {
    return (
      <section
        className="overflow-x-auto rounded-sm border border-border bg-surface shadow-page"
        aria-label={t('admin.audit.tableLabel')}
      >
        <p className="paper-grain border-b border-dashed border-border px-6 py-16 text-center text-foreground-muted">
          {t('admin.audit.noLogs')}
        </p>
        <div className="flex items-center justify-between px-6 py-4 border-t border-border">
          <span className="text-sm text-foreground-muted">{renderPaginationInfo()}</span>
        </div>
      </section>
    );
  }

  return (
    <section
      className="overflow-x-auto rounded-sm border border-border bg-surface shadow-page"
      aria-label={t('admin.audit.tableLabel')}
    >
      <table className="min-w-full divide-y divide-border">
        <thead className="bg-background-secondary">
          <tr>
            <th className="eyebrow px-6 py-3 text-left">{t('admin.audit.timestamp')}</th>
            <th className="eyebrow px-6 py-3 text-left">{t('admin.audit.actor')}</th>
            <th className="eyebrow px-6 py-3 text-left">{t('admin.audit.action')}</th>
            <th className="eyebrow px-6 py-3 text-left">{t('admin.audit.entity')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {data.entries.map((log) => (
            <tr key={log.id}>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-foreground-muted">
                {formatDateTime(new Date(log.createdAt))}
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-foreground">
                {log.actorEmail || t('admin.audit.systemActor')}
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-foreground-muted">
                <span className="px-2 inline-flex text-xs leading-5 font-semibold rounded-full bg-semantic-info/20 text-semantic-info-text">
                  {log.action}
                </span>
              </td>
              <td className="px-6 py-4 whitespace-nowrap text-sm text-foreground-muted">
                {log.entityType}: {log.entityId}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center justify-between px-6 py-4 border-t border-border">
        <span className="text-sm text-foreground-muted">{renderPaginationInfo()}</span>
        <div className="flex items-center gap-2">
          <button
            onClick={onPrev}
            disabled={page <= 1}
            className="touch-target px-3 py-1 text-sm border border-border rounded disabled:opacity-50 disabled:cursor-not-allowed bg-background text-foreground-muted hover:bg-background-secondary"
          >
            {t('admin.audit.previous')}
          </button>
          <span className="text-sm text-foreground-muted">
            {/* eslint-disable i18next/no-literal-string -- block form on purpose: the flagged node is the JSX expression, but prettier re-wraps the chained .replace() calls onto their own lines, so a disable-next-line above the opening brace stops reaching the reported lines after any reformat */}
            {t('admin.audit.pageOf')
              .replace('{page}', String(page))
              .replace('{total}', String(totalPages))}
            {/* eslint-enable i18next/no-literal-string */}
          </span>
          <button
            onClick={onNext}
            disabled={page >= totalPages}
            className="touch-target px-3 py-1 text-sm border border-border rounded disabled:opacity-50 disabled:cursor-not-allowed bg-background text-foreground-muted hover:bg-background-secondary"
          >
            {t('admin.audit.next')}
          </button>
        </div>
      </div>
    </section>
  );
}

interface AuditBodyProps extends AuditLogFilters {
  token: string;
  onPrev: () => void;
  onNext: () => void;
}

function AuditBody({ token, onPrev, onNext, ...filters }: AuditBodyProps) {
  const data = use(fetchAuditLogs({ ...filters, pageSize: PAGE_SIZE }, token));
  return (
    <AuditTable
      data={data}
      page={filters.page}
      total={data.total}
      onPrev={onPrev}
      onNext={onNext}
    />
  );
}

function AuditSkeleton() {
  return (
    <div
      className="flex justify-center rounded-sm border border-border bg-surface p-12 shadow-page"
      aria-busy="true"
      aria-live="polite"
    >
      <Spinner />
    </div>
  );
}

interface AuditErrorBoundaryProps {
  children: ReactNode;
}

interface AuditErrorBoundaryState {
  error: Error | null;
}

class AuditErrorBoundary extends Component<AuditErrorBoundaryProps, AuditErrorBoundaryState> {
  public state: AuditErrorBoundaryState = { error: null };

  public static getDerivedStateFromError(error: Error): AuditErrorBoundaryState {
    return { error };
  }

  public componentDidCatch(error: Error, _errorInfo: ErrorInfo): void {
    logClientEvent({
      level: 'error',
      traceId: createTraceId(),
      event: 'ui.audit-error-boundary',
      error: { name: error.name, message: error.message, stack: error.stack },
    });
  }

  public render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="mb-6 p-4 bg-semantic-error/10 border border-semantic-error/30 rounded-sm text-semantic-error-text"
        >
          {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}

export function AdminAuditPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sessionToken = useAuthStore((state) => state.sessionToken);

  const [page, setPage] = useState(1);
  const [entityType, setEntityType] = useState('');
  const [entityId, setEntityId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  // Refresh needs a real state change: setPage(p => p) is a no-op that never
  // re-renders, and the cleared data cache is only consulted on the next
  // render. AuditBody remounts via key and re-runs use(fetchAuditLogs(...)).
  const [refreshKey, setRefreshKey] = useState(0);

  const filtersRef = useRef({ page, entityType, entityId, dateFrom, dateTo });
  filtersRef.current = { page, entityType, entityId, dateFrom, dateTo };

  const handleBack = useCallback(() => {
    void navigate('/admin/books');
  }, [navigate]);

  const handleRefresh = useCallback(() => {
    invalidateAuditLogCache();
    setRefreshKey((k) => k + 1);
  }, []);

  const handleResetFilters = useCallback(() => {
    setEntityType('');
    setEntityId('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  }, []);

  const handlePreviousPage = useCallback(() => {
    setPage((p) => Math.max(1, p - 1));
  }, []);

  const handleNextPage = useCallback(() => {
    setPage((p) => p + 1);
  }, []);

  const handleExportCSV = useCallback(() => {
    const f = filtersRef.current;
    void fetchAuditLogs({ ...f, pageSize: PAGE_SIZE }, sessionToken)
      .then((d) => {
        const header = 'ID,Timestamp,Actor Email,Entity Type,Entity ID,Action,Payload\n';
        const rows = d.entries.map((log) => {
          const payload = log.payload ? `"${JSON.stringify(log.payload).replace(/"/g, '""')}"` : '';
          return `"${log.id}","${new Date(log.createdAt).toISOString()}","${(log.actorEmail || '').replace(/"/g, '""')}","${log.entityType.replace(/"/g, '""')}","${log.entityId.replace(/"/g, '""')}","${log.action.replace(/"/g, '""')}",${payload}`;
        });
        const csv = header + rows.join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `audit-log-${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      })
      .catch(() => undefined);
  }, [sessionToken]);

  return (
    <main id="main-content" className="min-h-dvh bg-background p-4 sm:p-6 lg:p-8">
      <Breadcrumb
        items={[
          { labelKey: 'admin.breadcrumb.home', href: AUDIT_ROUTES.admin },
          { labelKey: 'admin.breadcrumb.books', href: AUDIT_ROUTES.books },
          { labelKey: 'admin.breadcrumb.audit' },
        ]}
      />
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--color-rule)] pb-6">
        <div>
          <h1 className="text-balance-tight font-display text-3xl leading-tight text-foreground md:text-4xl">
            {t('admin.audit.title')}
          </h1>
          <button
            onClick={handleBack}
            className="touch-target mt-1 inline-flex items-center px-2 py-0.5 text-sm text-accent hover:opacity-80"
          >
            &larr; {t('admin.audit.backToBooks')}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <button
            onClick={handleExportCSV}
            className="px-4 py-2 bg-background border border-border rounded-md text-sm font-medium text-foreground-muted hover:bg-background-secondary"
          >
            {t('admin.audit.exportCsv')}
          </button>
          <button
            onClick={handleRefresh}
            className="px-4 py-2 bg-background border border-border rounded-md text-sm font-medium text-foreground-muted hover:bg-background-secondary"
          >
            {t('admin.audit.refresh')}
          </button>
          <LocaleSwitcher />
        </div>
      </header>

      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="audit-filter-entity-type" className="eyebrow block mb-1">
            {t('admin.audit.entityType')}
          </label>
          <select
            id="audit-filter-entity-type"
            aria-label={t('admin.audit.entityType')}
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 bg-background border border-border rounded-md text-sm text-foreground"
          >
            {ENTITY_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="audit-filter-entity-id" className="eyebrow block mb-1">
            {t('admin.audit.entityId')}
          </label>
          <input
            id="audit-filter-entity-id"
            type="text"
            value={entityId}
            onChange={(e) => {
              setEntityId(e.target.value);
              setPage(1);
            }}
            placeholder={t('admin.audit.filterByEntityId')}
            className="px-3 py-2 bg-background border border-border rounded-md text-sm text-foreground placeholder:text-foreground-muted"
          />
        </div>
        <div>
          <label htmlFor="audit-filter-date-from" className="eyebrow block mb-1">
            {t('admin.audit.dateFrom')}
          </label>
          <input
            id="audit-filter-date-from"
            type="date"
            aria-label={t('admin.audit.dateFrom')}
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 bg-background border border-border rounded-md text-sm text-foreground"
          />
        </div>
        <div>
          <label htmlFor="audit-filter-date-to" className="eyebrow block mb-1">
            {t('admin.audit.dateTo')}
          </label>
          <input
            id="audit-filter-date-to"
            type="date"
            aria-label={t('admin.audit.dateTo')}
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 bg-background border border-border rounded-md text-sm text-foreground"
          />
        </div>
        <button
          onClick={handleResetFilters}
          className="px-4 py-2 bg-background border border-border rounded-md text-sm font-medium text-foreground-muted hover:bg-background-secondary"
        >
          {t('admin.audit.resetFilters')}
        </button>
      </div>

      <Suspense fallback={<AuditSkeleton />}>
        <AuditErrorBoundary>
          <AuditBody
            key={refreshKey}
            token={sessionToken ?? ''}
            page={page}
            pageSize={PAGE_SIZE}
            entityType={entityType}
            entityId={entityId}
            dateFrom={dateFrom}
            dateTo={dateTo}
            onPrev={handlePreviousPage}
            onNext={handleNextPage}
          />
        </AuditErrorBoundary>
      </Suspense>
    </main>
  );
}
