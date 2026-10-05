import { useMemo, useState } from 'react';
import { AppConfig, ParsedClass } from '../../lib/types';
import { buildIncomeReport, buildIncomeYears, type IncomeReport } from '../../lib/income/report';
import { effectiveHex } from '../../lib/studioColors';
import type { AppLayout } from '../../hooks/useCompactLayout';
import { formatEuro, MONTH_NAMES } from '../format';

interface Props {
  layout?: AppLayout;
  classes: ParsedClass[];
  config: AppConfig;
}

interface ChartProps {
  report: IncomeReport;
  yAxisMax: number;
}

function yoyClasses(yoyPercent: number | null): string {
  if (yoyPercent === null) return 'border-gray-300 bg-gray-50 text-gray-500';
  if (yoyPercent < 0) return 'border-red-200 bg-red-50 text-red-700';
  return 'border-emerald-200 bg-emerald-50 text-emerald-700';
}

// Desktop: stacked vertical bars on a shared y axis.
function MonthlyColumns({ report, yAxisMax }: ChartProps) {
  return (
    <div className="min-w-[760px]">
      <div className="grid grid-cols-[3.25rem_1fr] gap-3">
        <div className="h-80 flex flex-col justify-between items-end pb-8 text-xs text-gray-400">
          <span>{formatEuro(yAxisMax)}</span>
          <span>{formatEuro(yAxisMax * 0.66)}</span>
          <span>{formatEuro(yAxisMax * 0.33)}</span>
          <span>€0</span>
        </div>

        <div>
          <div
            className="h-80 grid grid-cols-12 gap-2 items-end border-l border-b border-gray-300 px-3 pt-8"
            style={{
              background:
                'repeating-linear-gradient(to top, #ffffff 0, #ffffff 78px, #f3f4f6 79px)',
            }}
          >
            {report.months.map((month) => {
              const height = report.maxMonthTotal === 0 ? 0 : (month.total / yAxisMax) * 100;
              let cumulative = 0;
              return (
                <div
                  key={month.monthName}
                  className="relative h-full flex items-end justify-center"
                  title={`${month.monthName}: ${formatEuro(month.total)}`}
                >
                  <span
                    className={`absolute left-1/2 -translate-x-1/2 top-0 rounded-full border px-1.5 py-0.5 text-[10px] leading-none whitespace-nowrap ${yoyClasses(
                      month.yoyPercent
                    )}`}
                  >
                    {month.yoyLabel}
                  </span>
                  <div className="relative w-full max-w-10" style={{ height: `${height}%` }}>
                    {month.studios.map((segment) => {
                      const segmentHeight =
                        month.total === 0 ? 0 : (segment.total / month.total) * 100;
                      const bottom = cumulative;
                      cumulative += segmentHeight;
                      return (
                        <div
                          key={segment.studioName}
                          className="absolute left-0 right-0"
                          style={{
                            bottom: `${bottom}%`,
                            height: `${segmentHeight}%`,
                            backgroundColor: segment.color,
                          }}
                          title={`${segment.studioName}: ${formatEuro(segment.total)}`}
                        />
                      );
                    })}
                    {month.total > 0 && (
                      <div className="absolute inset-x-0 top-0 h-full rounded-t border border-black/5 pointer-events-none" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="grid grid-cols-12 gap-2 px-3 pt-2 text-center text-xs text-gray-600">
            {report.months.map((month) => (
              <span key={month.monthName}>{month.monthName}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// Mobile: one card per month with a horizontal stacked bar.
function MonthlyCards({ report, yAxisMax }: ChartProps) {
  return (
    <section aria-label="Monthly income" className="flex min-w-0 flex-col gap-3">
      {report.months.map((month) => {
        const monthName = MONTH_NAMES[month.monthIndex];
        return (
          <article key={month.monthName} className="rounded-lg border border-gray-200 bg-white p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-medium text-gray-900">{monthName}</h3>
                <p className="mt-0.5 font-semibold text-gray-900">{formatEuro(month.total)}</p>
              </div>
              <span
                className={`rounded-full border px-2 py-1 text-xs font-medium ${yoyClasses(
                  month.yoyPercent
                )}`}
              >
                {month.yoyLabel}
              </span>
            </div>

            <div
              className="mt-3 h-4 overflow-hidden rounded bg-gray-100"
              data-empty={month.total === 0 || undefined}
              aria-label={`${monthName} income bar`}
            >
              {month.total > 0 && (
                <div
                  className="flex h-full"
                  style={{ width: `${(month.total / yAxisMax) * 100}%` }}
                >
                  {month.studios.map((segment) => (
                    <span
                      key={segment.studioName}
                      className="h-full"
                      style={{
                        width: `${(segment.total / month.total) * 100}%`,
                        backgroundColor: segment.color,
                      }}
                      title={`${segment.studioName}: ${formatEuro(segment.total)}`}
                    />
                  ))}
                </div>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}

export function IncomeTab({ layout = 'desktop', classes, config }: Props) {
  const mobile = layout === 'mobile';
  const currentYear = new Date().getFullYear();
  const availableYears = useMemo(() => buildIncomeYears(classes), [classes]);
  const yearOptions = availableYears.length > 0 ? availableYears : [currentYear];
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const year =
    selectedYear !== null && yearOptions.includes(selectedYear) ? selectedYear : yearOptions[0];
  const report = useMemo(() => buildIncomeReport(classes, config, year), [classes, config, year]);
  const yAxisMax = Math.max(100, Math.ceil(report.maxMonthTotal / 500) * 500);

  return (
    <div className={`${mobile ? 'min-w-0 ' : ''}p-4 flex flex-col gap-5`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            {mobile ? 'Income' : 'Monthly Income'}
          </h2>
          <p className="text-sm text-gray-500">
            {mobile
              ? `Monthly studio income for ${year}`
              : `Stacked by studio · January to December ${year}`}
          </p>
        </div>
        <select
          value={year}
          onChange={(event) => setSelectedYear(Number(event.target.value))}
          className={`rounded border border-gray-300 bg-white px-3 text-gray-800 ${
            mobile ? 'min-h-12 text-base' : 'py-1.5 text-sm'
          }`}
          aria-label="Income year"
        >
          {yearOptions.map((optionYear) => (
            <option key={optionYear} value={optionYear}>
              {optionYear}
            </option>
          ))}
        </select>
      </div>

      {mobile ? (
        <dl className="grid grid-cols-2 gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
          <div>
            <dt className="text-gray-500">Annual total</dt>
            <dd className="mt-1 font-semibold text-gray-900">{formatEuro(report.yearTotal)}</dd>
          </div>
          <div>
            <dt className="text-gray-500">Maximum month</dt>
            <dd className="mt-1 font-semibold text-gray-900">{formatEuro(report.maxMonthTotal)}</dd>
          </div>
        </dl>
      ) : (
        <div className="flex items-center gap-4 text-sm">
          <div className="font-semibold text-gray-800">Total: {formatEuro(report.yearTotal)}</div>
          <div className="text-gray-400">Max month: {formatEuro(report.maxMonthTotal)}</div>
        </div>
      )}

      {mobile ? (
        <MonthlyCards report={report} yAxisMax={yAxisMax} />
      ) : (
        <MonthlyColumns report={report} yAxisMax={yAxisMax} />
      )}

      <div
        aria-label="Studio legend"
        className="flex flex-wrap items-center gap-3 text-sm text-gray-600"
      >
        {Object.entries(config.studios).map(([studioName, studio]) => (
          <span key={studioName} className="inline-flex items-center gap-1.5">
            <span
              className="h-3 w-3 rounded-sm"
              style={{ backgroundColor: effectiveHex(studioName, studio.color) }}
            />
            {studioName}
          </span>
        ))}
      </div>
    </div>
  );
}
