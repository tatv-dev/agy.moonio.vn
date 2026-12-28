import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { PopoverPicker } from './PopoverPicker';
import './FilterControls.css';

export interface PaginationProps {
  page: number;
  pages: number;
  onPageChange: (page: number) => void;
  pageSize?: number;
  pageSizes?: number[];
  onPageSizeChange?: (size: number) => void;
  ariaLabel?: string;
  pageSizeLabel?: string;
  className?: string;
}

function pageWindow(page: number, pages: number) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, 0, pages];
  if (page >= pages - 3) return [1, 0, pages - 4, pages - 3, pages - 2, pages - 1, pages];
  return [1, 0, page - 1, page, page + 1, 0, pages];
}

export function Pagination({
  page,
  pages,
  onPageChange,
  pageSize,
  pageSizes = [25, 50, 100],
  onPageSizeChange,
  ariaLabel = 'Pagination',
  pageSizeLabel = 'Items per page',
  className,
}: PaginationProps) {
  return (
    <div className={className ? `ui-pagination ${className}` : 'ui-pagination'}>
      {pageSize !== undefined && onPageSizeChange && (
        <PopoverPicker label={pageSizeLabel} text={`${pageSize} / page`} width={124}>
          {close => (
            <div className="ui-select-menu">
              {pageSizes.map(n => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={pageSize === n}
                  onClick={() => {
                    onPageSizeChange(n);
                    close();
                  }}
                >
                  {n} / page
                  {pageSize === n && <Check size={14} aria-hidden="true" />}
                </button>
              ))}
            </div>
          )}
        </PopoverPicker>
      )}
      <nav aria-label={ariaLabel}>
        <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeft size={15} />
        </button>
        {pageWindow(page, pages).map((n, i) =>
          n ? (
            <button
              type="button"
              key={n}
              aria-current={page === n ? 'page' : undefined}
              onClick={() => onPageChange(n)}
            >
              {n}
            </button>
          ) : (
            <span key={`gap-${i}`}>…</span>
          ),
        )}
        <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>
          <ChevronRight size={15} />
        </button>
      </nav>
    </div>
  );
}
