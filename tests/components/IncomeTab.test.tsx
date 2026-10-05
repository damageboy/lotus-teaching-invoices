import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { IncomeTab } from '../../src/components/IncomeTab/index.js';
import { ParsedClass } from '../../src/lib/types.js';
import { parsedClass } from '../helpers/calendar-fixtures.js';
import { appConfig, studio } from '../helpers/config-fixtures.js';

(globalThis as unknown as { React: typeof React }).React = React;

const currentYear = new Date().getFullYear();
const previousYear = currentYear - 1;

const rateTiers = (rate: number) => [{ minStudents: 1, maxStudents: null, rate }];
const config = appConfig({
  studios: {
    Alpha: studio({ fullName: 'Alpha', rateTiers: rateTiers(100), color: '#059669' }),
    Beta: studio({ fullName: 'Beta', rateTiers: rateTiers(50), color: '#0284c7' }),
  },
});

const lesson = (studioName: string, date: string) => parsedClass({ studioName, date });
const classes: ParsedClass[] = [
  lesson('Alpha', `${previousYear}-01-10`),
  lesson('Alpha', `${currentYear}-01-10`),
  lesson('Beta', `${currentYear}-01-11`),
];

function renderIncome(props: Partial<React.ComponentProps<typeof IncomeTab>> = {}): string {
  return renderToStaticMarkup(<IncomeTab classes={classes} config={config} {...props} />);
}

describe('IncomeTab', () => {
  it('renders monthly income chart labels, year selector, legend, and YoY badge', () => {
    const html = renderIncome({ layout: 'desktop' });

    for (const text of [
      'Monthly Income',
      `<option value="${currentYear}" selected="">${currentYear}</option>`,
      `<option value="${previousYear}">${previousYear}</option>`,
      'Jan',
      'Dec',
      'Alpha',
      'Beta',
      '€150.00',
      '+50%',
      'min-w-[760px]',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('uses years with historical data for the selector and excludes future recurring years', () => {
    const html = renderIncome({
      classes: [
        ...classes,
        lesson('Alpha', `${currentYear + 1}-01-10`),
        lesson('Alpha', `${currentYear - 3}-01-10`),
      ],
    });

    expect(html).toContain(`<option value="${currentYear - 3}">${currentYear - 3}</option>`);
    expect(html).not.toContain(`<option value="${currentYear + 1}">`);
  });
});

describe('Mobile Income', () => {
  it('renders full monthly rows, totals, legend, and year-over-year labels without the desktop chart width', () => {
    const html = renderIncome({ layout: 'mobile' });

    for (const text of [
      'Annual total',
      'January',
      'December',
      '€150.00',
      '+50%',
      'Alpha',
      'Beta',
      '#059669',
      'width:30%',
      'width:66.66666666666666%',
      'width:33.33333333333333%',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('min-w-[760px]');
  });

  it('keeps all twelve zero-total month rows visible', () => {
    const html = renderIncome({ classes: [], layout: 'mobile' });
    const document = new JSDOM(html).window.document;
    const rows = [...document.querySelectorAll('article')];

    for (let month = 0; month < 12; month += 1) {
      const name = new Date(2026, month, 1).toLocaleString('en-US', { month: 'long' });
      const row = rows.find((article) => article.textContent?.includes(name));
      expect(row?.textContent).toContain('€0.00');
    }
    expect(html).toContain('Annual total');
    expect(html).toContain('data-empty="true"');
    expect(document.querySelector('select[aria-label="Income year"]')?.className).toContain(
      'text-base'
    );
  });
});
